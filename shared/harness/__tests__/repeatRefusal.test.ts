import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";

const { mockStream, mockRunTool } = vi.hoisted(() => ({ mockStream: vi.fn(), mockRunTool: vi.fn() }));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, streamChat: mockStream, runTool: mockRunTool };
});

import { runTurn, repeatRefusal, REPEAT_QUOTE_CHARS, MAX_REPEATS } from "../agent";
import { WHY_AGAIN } from "../violations";

// A call that already ran as often as allowed in one reply is refused. The
// refusal quotes a short clip of what the call returned, word for word, so the
// model sees what it already has and tries something else. The harness never
// reads the result; it only copies the start of it.

const call = (id: string, name: string, args: object) => ({ id, name, arguments: JSON.stringify(args) });

function setup() {
  const cb: Partial<RunTurnCallbacks> = {
    host: testHost,
    setMessages: () => {}, setError: () => {}, setFailed: () => {}, setUsage: () => {}, setAbort: () => {},
    refreshModels: () => {}, askUser: async () => true,
    todosRef: { current: [] }, planRef: { current: null }, planRunningRef: { current: false },
  };
  const config: RunTurnConfig = {
    connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false,
    systemPrompt: "sys", toolDefinitions: [], toolContextUpdate: "", seenUpdate: "",
    history: [], forgotten: [], workingDir: "/work", attached: [], chatId: "a",
    controller: new AbortController(), started: 0, text: "hi",
  };
  return { config, cb: cb as RunTurnCallbacks };
}

const toolText = (messages: any[]) => messages.filter((m) => m.role === "tool").map((m) => m.content as string);

// The model asks for the same calls round after round, then ends the reply.
function asks(...rounds: object[][]) {
  for (const round of rounds) {
    mockStream.mockResolvedValueOnce({ toolCalls: round, usage: undefined });
  }
  mockStream.mockResolvedValue({ toolCalls: [], usage: undefined });
}

beforeEach(() => {
  mockStream.mockReset();
  mockRunTool.mockReset();
});

describe("repeatRefusal", () => {
  it("quotes a short earlier result and says to try something else", () => {
    const text = repeatRefusal(2, "No lines match /x/.");
    expect(text).toContain("already ran 2 times");
    expect(text).toContain("No lines match /x/.");
    expect(text).toMatch(/different file, folder or approach/);
  });

  it("cuts a long earlier result to the clip length and says how long it was", () => {
    const long = "a".repeat(REPEAT_QUOTE_CHARS + 500);
    const text = repeatRefusal(2, long);
    expect(text).toContain("a".repeat(REPEAT_QUOTE_CHARS));
    expect(text).not.toContain("a".repeat(REPEAT_QUOTE_CHARS + 1));
    expect(text).toContain(`${long.length} characters in all`);
  });

  it("falls back to the plain text when no earlier result is known", () => {
    expect(repeatRefusal(2, undefined)).toBe("this exact call already ran 2 times in this reply; answer with what you have");
  });
});

describe("the repeat refusal in a reply", () => {
  it("quotes what the same call returned the last time", async () => {
    mockRunTool.mockResolvedValue({ result: "No lines match /liveRuns/. 1 file was searched: a.ts" });
    const same = (id: string) => call(id, "grep", { pattern: "liveRuns" });
    asks([same("1")], [same("2")], [same("3")]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const out = toolText(r.messages);
    expect(out).toHaveLength(MAX_REPEATS + 1);
    expect(mockRunTool).toHaveBeenCalledTimes(MAX_REPEATS);
    expect(out[0]).toBe("No lines match /liveRuns/. 1 file was searched: a.ts");
    expect(out[2]).toMatch(/^Error: this exact call already ran 2 times in this reply/);
    expect(out[2]).toContain("No lines match /liveRuns/. 1 file was searched: a.ts");
  });

  it("quotes each call's own result, not another call's", async () => {
    mockRunTool.mockImplementation(async (c: any) => ({ result: `result of ${JSON.parse(c.arguments).pattern}` }));
    const a = (id: string) => call(id, "grep", { pattern: "alpha" });
    const b = (id: string) => call(id, "grep", { pattern: "beta" });
    asks([a("1"), b("2")], [a("3"), b("4")], [a("5"), b("6")]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const out = toolText(r.messages);
    expect(out[4]).toContain("result of alpha");
    expect(out[4]).not.toContain("result of beta");
    expect(out[5]).toContain("result of beta");
    expect(out[5]).not.toContain("result of alpha");
  });

  it("lets a call run again after a file changes", async () => {
    mockRunTool.mockImplementation(async (c: any) => ({ result: c.name === "write_file" ? "Wrote it." : "same" }));
    const read = (id: string) => call(id, "read_file", { path: "a.ts" });
    asks([read("1")], [read("2")], [call("3", "write_file", { path: "a.ts", content: "x" })], [read("4")]);
    const t = setup();
    const r = await runTurn(t.config, t.cb);
    const out = toolText(r.messages);
    // The second read is a reread (violations.ts), so it carries the note asking
    // why; the read after the write is not one.
    expect(out).toEqual(["same", `same\n\nNote: you read a.ts 1 call ago and it hasn't changed since. ${WHY_AGAIN}`, "Wrote it.", "same"]);
  });
});
