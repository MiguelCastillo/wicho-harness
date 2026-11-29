// How a runner's reply hands the chat answer check to the turn loop: a chat
// reply gets it, built with the session's stored connection and model and the
// read-only tools under the chat's own `:answer-check` id; a plan step and a
// compaction don't, and nor does a run with the check off.
import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { ChatMessage, Session } from "../../types/index";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { RunnerEnv, RunnerHandle } from "../runnerTypes";

const { mockRunTurn, mockListModels, mockStream, mockRunTool, mockName } = vi.hoisted(() => ({
  mockRunTurn: vi.fn(),
  mockListModels: vi.fn(),
  mockStream: vi.fn(),
  mockRunTool: vi.fn(),
  mockName: vi.fn(),
}));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, listModels: mockListModels, streamChat: mockStream, runTool: mockRunTool };
});
vi.mock("../agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent")>();
  return { ...actual, runTurn: mockRunTurn };
});
vi.mock("../sessionNaming", () => ({ askForSessionName: mockName }));

import { makeReply } from "../runnerReply";

const definitions = [
  { type: "function", function: { name: "read_file" } },
  { type: "function", function: { name: "write_file" } },
  { type: "function", function: { name: "grep" } },
];

function env(checkAnswers: boolean | undefined): RunnerEnv {
  return {
    connector: { id: "c", kind: "anthropic", api: "anthropic-messages" } as any,
    model: "m",
    models: [],
    toolContext: { definitions, checkCommands: {}, systemPrompt: "sys", update: "" } as any,
    host: testHost,
    toolsOn: true,
    modelOptions: { think: true },
    ...(checkAnswers === undefined ? {} : { checkAnswers }),
  };
}

function handle(e: RunnerEnv): RunnerHandle {
  let session: Session = {
    id: "a", title: "a", model: "m", messages: [], contextStart: 0, workingDir: "/work",
    attachments: [{ path: "/docs", kind: "folder", source: "user" } as any],
    usage: null, failed: null, plan: [{ id: "s1", text: "One", status: "running" }],
  } as Session;
  return {
    sessionId: "a", env: e, getSession: () => session, edit: (fn) => { session = fn(session); },
    setError: vi.fn(), setAbort: vi.fn(), askUser: vi.fn(),
    planRunningRef: { current: false }, planRef: { current: null }, readImage: vi.fn(),
  };
}

// Records what runTurn was given and finishes the turn.
const given: { config: RunTurnConfig; cb: RunTurnCallbacks }[] = [];
beforeEach(() => {
  given.length = 0;
  mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
    given.push({ config, cb });
    const messages: ChatMessage[] = [...config.history, { role: "user", content: config.text }, { role: "assistant", content: "Done." }];
    return { ok: true, messages, attached: config.attached };
  });
  mockListModels.mockReset().mockResolvedValue([{ id: "m", status: "loaded" }]);
  mockStream.mockReset();
  mockRunTool.mockReset();
  mockName.mockReset().mockResolvedValue(null);
});

describe("the answer check a reply hands the turn loop", () => {
  it("a chat reply gets it, with the session's connection, model and read-only tools", async () => {
    await makeReply(handle(env(true)))("the question", []);
    const { config, cb } = given[0];
    expect(config.checkAnswers).toBe(true);
    expect(cb.checkAnswer).toBeTypeOf("function");

    // One read, then the verdict.
    mockStream
      .mockImplementationOnce(async () => ({ toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"a.ts"}' }] }))
      .mockImplementationOnce(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
        onDelta({ content: "OK" });
        return { toolCalls: [] };
      });
    mockRunTool.mockResolvedValue({ result: "file text" });
    const signal = new AbortController().signal;
    const found = await cb.checkAnswer!("the question", "", [{ role: "assistant", content: "the answer" }], signal);

    expect(found.verdict).toBe("ok");
    const req = mockStream.mock.calls[0][0];
    expect(req).toMatchObject({ connectorId: "c", kind: "anthropic", api: "anthropic-messages", model: "m", options: { think: true }, purpose: { kind: "answerCheck", round: 0 } });
    expect(req.tools.map((d: any) => d.function.name)).toEqual(["read_file", "grep"]);
    expect(mockRunTool).toHaveBeenCalledWith(
      expect.objectContaining({ name: "read_file" }),
      { chatId: "a:answer-check", workingDir: "/work", attachments: ["/docs"] },
      signal,
    );
  });

  it.each([
    ["a plan step", { planStep: "s1" }],
    ["a compaction", { compact: true }],
  ] as const)("%s doesn't get it", async (_n, opts) => {
    await makeReply(handle(env(true)))("go", [], opts);
    expect(given[0].config.checkAnswers).toBeUndefined();
    expect(given[0].cb.checkAnswer).toBeUndefined();
  });

  it.each([[false], [undefined]])("a run with the check %s doesn't get it", async (on) => {
    await makeReply(handle(env(on)))("the question", []);
    expect(given[0].config.checkAnswers).toBeUndefined();
    expect(given[0].cb.checkAnswer).toBeUndefined();
  });
});
