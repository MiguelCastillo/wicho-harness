import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, shouldBlockRepeat, recordCall } from "../agent";

const idea = (id: string, text: string) => ({ id, name: "add_idea", arguments: JSON.stringify({ text }) });
const action = (id: string, text: string, can_do?: boolean) => ({ id, name: "add_action_item", arguments: JSON.stringify({ text, can_do }) });

function setup(planning = true) {
  mockRunTool.mockResolvedValue({ result: "Shown to the user." });
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
    planAnchor: null, planContext: null, planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "hi",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

const assistants = (messages: any[]) => messages.filter((m) => m.role === "assistant");

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("ideas and action items in a turn", () => {
  it("records them on the reply and ends the turn after the round", async () => {
    mockStream.mockResolvedValueOnce({ toolCalls: [idea("i1", " Try X "), action("a1", "Restart it", true)], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    const [reply] = assistants(r.messages);
    expect(reply.notes).toEqual([
      { kind: "idea", text: "Try X" },
      { kind: "action", text: "Restart it", canDo: true },
    ]);
    expect(reply.toolCalls).toHaveLength(2);
    expect(r.messages.filter((m) => m.role === "tool")).toHaveLength(2);
  });

  it("keeps at most two ideas", async () => {
    mockStream.mockResolvedValueOnce({ toolCalls: [idea("1", "a"), idea("2", "b"), idea("3", "c")], usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(assistants(r.messages)[0].notes.map((n: any) => n.text)).toEqual(["a", "b"]);
  });

  it("does not stop the model for sending the same note many times in a reply", async () => {
    const same = [1, 2, 3, 4, 5, 6].map((i) => action(`a${i}`, "Same thing"));
    mockStream.mockResolvedValueOnce({ toolCalls: same, usage: undefined });
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    expect(r.ok).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.messages.filter((m) => m.role === "tool").every((m) => m.content === "Shown to the user.")).toBe(true);
    expect(assistants(r.messages)[0].notes).toHaveLength(6);
  });

  it("runs another tool called in the same round, saves both results and makes no second model call", async () => {
    mockStream.mockResolvedValueOnce({
      toolCalls: [{ id: "r1", name: "read_file", arguments: JSON.stringify({ path: "a.txt" }) }, idea("i1", "Try X")],
      usage: undefined,
    });
    const t = setup();
    mockRunTool.mockImplementation(async (call: any) => ({ result: call.name === "read_file" ? "file contents" : "Shown to the user." }));
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(mockRunTool.mock.calls.map((c) => c[0].name)).toEqual(["read_file", "add_idea"]);
    const tools = r.messages.filter((m) => m.role === "tool");
    expect(tools.map((m) => m.content)).toEqual(["file contents", "Shown to the user."]);
    const [reply] = assistants(r.messages);
    expect(reply.toolCalls).toHaveLength(2);
    expect(reply.notes).toEqual([{ kind: "idea", text: "Try X" }]);
  });

  it("goes on when the call was refused, and records nothing", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "")], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    mockRunTool.mockResolvedValue({ result: "Error: text is required" });
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(assistants(r.messages)[0].notes).toBeUndefined();
  });

  it("ends the turn after the round even when the plan tool is off and it is not a plan step", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup(false);
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(1);
    expect(assistants(r.messages)[0].notes).toEqual([{ kind: "idea", text: "x" }]);
  });

  it("does not end a plan step", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    t.config.planStep = "s1";
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(2);
    expect(assistants(r.messages)[0].notes).toEqual([
      { kind: "idea", text: "x", context: "From a plan step. Files this step changed so far: none." },
    ]);
  });

  it("tells a plan step the note is kept and the step goes on, and a chat reply 'Shown to the user.'", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const step = setup();
    step.config.planStep = "s1";
    const r = await runTurn(step.config, step.cb);
    const answer = r.messages.find((m) => m.role === "tool")!.content;
    expect(answer).toContain("Kept until the whole plan finishes");
    expect(answer).toContain("reply with text only and no tool calls");
    expect(answer).toContain("Calling more tools (including note tools) does not end the step");

    mockStream.mockReset();
    mockStream.mockResolvedValueOnce({ toolCalls: [idea("i2", "y")], usage: undefined });
    const chat = setup();
    const c = await runTurn(chat.config, chat.cb);
    expect(c.messages.find((m) => m.role === "tool")!.content).toBe("Shown to the user.");
  });

  it("keeps the plain answer for a refused note inside a plan step", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "")], usage: undefined })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    t.config.planStep = "s1";
    mockRunTool.mockResolvedValue({ result: "Error: text is required" });
    const r = await runTurn(t.config, t.cb);
    expect(r.messages.find((m) => m.role === "tool")!.content).toBe("Error: text is required");
  });

  it("asks a plan step once for its text when the round after a note comes back empty", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockRejectedValueOnce(new Error("The model sent nothing (stop reason: end_turn)."))
      .mockResolvedValueOnce({ toolCalls: [], usage: undefined });
    mockStream.mockImplementation(async (req: any, onDelta: any) => {
      onDelta({ content: "Did the work." });
      return { toolCalls: [], usage: undefined };
    });
    const t = setup();
    t.config.planStep = "s1";
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(3);
    expect(r.ok).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.messages.some((m) => m.role === "user" && /step reply as text/.test(m.content))).toBe(true);
  });

  it("fails the step when the reply is empty twice", async () => {
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockRejectedValue(new Error("The model sent nothing."));
    const t = setup();
    t.config.planStep = "s1";
    const r = await runTurn(t.config, t.cb);
    expect(mockStream).toHaveBeenCalledTimes(3);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("The model sent nothing");
  });

  it("does not retry an empty reply that did not follow a note, or outside a plan step", async () => {
    mockStream.mockRejectedValue(new Error("The model sent nothing."));
    const a = setup();
    a.config.planStep = "s1";
    expect((await runTurn(a.config, a.cb)).ok).toBe(false);
    expect(mockStream).toHaveBeenCalledTimes(1);
    mockStream.mockReset();
    mockStream
      .mockResolvedValueOnce({ toolCalls: [idea("i1", "x")], usage: undefined })
      .mockRejectedValue(new Error("The model sent nothing."));
    const b = setup();
    expect((await runTurn(b.config, b.cb)).ok).toBe(true);
    expect(mockStream).toHaveBeenCalledTimes(1);
  });

  it("gives a note from a plan step its step number, step text and the files changed so far", async () => {
    mockStream
      .mockResolvedValueOnce({
        toolCalls: [{ id: "w1", name: "write_file", arguments: JSON.stringify({ path: "a.ts", content: "x" }) }, idea("i1", "Try X")],
        usage: undefined,
      })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    t.config.planStep = "s2";
    t.cb.planRef.current = [
      { id: "s1", text: "First thing", status: "done" },
      { id: "s2", text: "Second thing", status: "running" },
      { id: "s3", text: "Third thing", status: "pending" },
    ] as any;
    mockRunTool.mockImplementation(async (call: any) => ({ result: call.name === "write_file" ? "Wrote a.ts" : "Shown to the user." }));
    const r = await runTurn(t.config, t.cb);
    const [reply] = assistants(r.messages);
    expect(reply.notes).toEqual([
      { kind: "idea", text: "Try X", context: "From step 2 of 3: Second thing. Files this step changed so far: a.ts." },
    ]);
  });

  it("holds an add_todo from a plan step as an idea and leaves the todo list unchanged", async () => {
    mockStream
      .mockResolvedValueOnce({
        toolCalls: [{ id: "t1", name: "add_todo", arguments: JSON.stringify({ summary: "Fix the thing", description: "It is slow" }) }],
        usage: undefined,
      })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const changeTodos = vi.fn();
    t.cb.changeTodos = changeTodos;
    t.config.planStep = "s1";
    t.cb.planRef.current = [{ id: "s1", text: "Only step", status: "running" }] as any;
    mockRunTool.mockResolvedValue({ result: "Added." });
    const r = await runTurn(t.config, t.cb);
    expect(changeTodos).not.toHaveBeenCalled();
    expect(assistants(r.messages)[0].notes).toEqual([
      { kind: "idea", text: "Fix the thing: It is slow", context: "From step 1 of 1: Only step. Files this step changed so far: none." },
    ]);
    expect(r.messages.find((m) => m.role === "tool")!.content).toContain("Kept until the whole plan finishes");
  });

  it("still applies an add_todo outside a plan step", async () => {
    mockStream
      .mockResolvedValueOnce({
        toolCalls: [{ id: "t1", name: "add_todo", arguments: JSON.stringify({ summary: "Fix the thing" }) }],
        usage: undefined,
      })
      .mockResolvedValue({ toolCalls: [], usage: undefined });
    const t = setup();
    const changeTodos = vi.fn();
    t.cb.changeTodos = changeTodos;
    mockRunTool.mockResolvedValue({ result: "Added." });
    const r = await runTurn(t.config, t.cb);
    expect(changeTodos).toHaveBeenCalledTimes(1);
    expect(assistants(r.messages)[0].notes).toBeUndefined();
  });

  it("never counts them as repeats", async () => {
    const ran = new Map<string, number>();
    const c = { id: "x", name: "add_idea", arguments: '{"text":"same"}' };
    for (let i = 0; i < 10; i++) recordCall(ran, c);
    expect(ran.size).toBe(0);
    expect(shouldBlockRepeat(ran, c).blocked).toBe(false);
  });
});
