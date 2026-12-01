// How a runner's reply hands verification to the turn loop: a chat
// reply gets it, built with the session's stored connection and model and the
// read-only tools under the chat's own `:verification` id; a plan step and a
// compaction don't, and nor does a run with verification off.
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

function env(verifyAnswers: boolean | undefined, verificationKind?: string): RunnerEnv {
  return {
    ...(verificationKind === undefined ? {} : { verificationKind }),
    connector: { id: "c", kind: "anthropic", api: "anthropic-messages" } as any,
    model: "m",
    models: [],
    toolContext: { definitions, checkCommands: {}, systemPrompt: "sys", update: "" } as any,
    host: testHost,
    toolsOn: true,
    modelOptions: { think: true },
    ...(verifyAnswers === undefined ? {} : { verifyAnswers }),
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

describe("the verification a reply hands the turn loop", () => {
  it("a chat reply gets it, with the session's connection, model and read-only tools", async () => {
    await makeReply(handle(env(true)))("the question", []);
    const { config, cb } = given[0];
    expect(config.verifyAnswers).toBe(true);
    expect(cb.verifyAnswer).toBeTypeOf("function");

    // One read, then the verdict.
    mockStream
      .mockImplementationOnce(async () => ({ toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"a.ts"}' }] }))
      .mockImplementationOnce(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
        onDelta({ content: "OK" });
        return { toolCalls: [] };
      });
    mockRunTool.mockResolvedValue({ result: "file text" });
    const signal = new AbortController().signal;
    const found = await cb.verifyAnswer!("the question", "", [{ role: "assistant", content: "the answer" }], signal);

    expect(found.verdict).toBe("ok");
    const req = mockStream.mock.calls[0][0];
    expect(req).toMatchObject({ connectorId: "c", kind: "anthropic", api: "anthropic-messages", model: "m", options: { think: true }, purpose: { kind: "verification", round: 0 } });
    expect(req.tools.map((d: any) => d.function.name)).toEqual(["read_file", "grep"]);
    expect(mockRunTool).toHaveBeenCalledWith(
      expect.objectContaining({ name: "read_file" }),
      { chatId: "a:verification", workingDir: "/work", attachments: ["/docs"] },
      signal,
    );
  });

  it.each([
    ["a plan step", { planStep: "s1" }],
    ["a compaction", { compact: true }],
  ] as const)("%s doesn't get it", async (_n, opts) => {
    await makeReply(handle(env(true)))("go", [], opts);
    expect(given[0].config.verifyAnswers).toBeUndefined();
    expect(given[0].cb.verifyAnswer).toBeUndefined();
  });

  it.each([[false], [undefined]])("a run with the check %s doesn't get it", async (on) => {
    await makeReply(handle(env(on)))("the question", []);
    expect(given[0].config.verifyAnswers).toBeUndefined();
    expect(given[0].cb.verifyAnswer).toBeUndefined();
  });
});

describe("the tokens verification used", () => {
  // A turn whose reply used 100 in / 20 out / 5 cache read / 2 cache written,
  // then ran the check (when it was handed one) with the signal given.
  function turnWithCheck(signal: () => AbortSignal = () => new AbortController().signal) {
    mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setUsage({ contextTokens: 300, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 2 } as any);
      if (cb.verifyAnswer) {
        await cb.verifyAnswer("the question", "", [{ role: "assistant", content: "Done." }], signal()).catch(() => null);
      }
      const messages: ChatMessage[] = [...config.history, { role: "user", content: config.text }, { role: "assistant", content: "Done." }];
      return { ok: true, messages, attached: config.attached };
    });
  }
  // Two check rounds: a read, then the verdict, each with its own counts.
  function checkRounds(verdict = "OK") {
    mockStream
      .mockImplementationOnce(async () => ({
        toolCalls: [{ id: "r1", name: "read_file", arguments: '{"path":"a.ts"}' }],
        usage: { contextTokens: 0, inputTokens: 40, outputTokens: 6, cacheReadTokens: 10, cacheWriteTokens: 3 },
      }))
      .mockImplementationOnce(async (_req: unknown, onDelta: (d: { content?: string }) => void) => {
        onDelta({ content: verdict });
        return { toolCalls: [], usage: { contextTokens: 0, inputTokens: 50, outputTokens: 4, cacheReadTokens: 20, cacheWriteTokens: 0 } };
      });
    mockRunTool.mockResolvedValue({ result: "file text" });
  }
  const recorded = (h: RunnerHandle) => (h.recordUsage as ReturnType<typeof vi.fn>).mock.calls.map((c) => c[0]);

  it("goes into the turn's totals and is recorded apart, with the verdict", async () => {
    turnWithCheck();
    checkRounds("FIX: Read the file first.");
    const h = { ...handle(env(true)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    const [rec] = recorded(h);
    expect(rec).toMatchObject({ input: 190, output: 30, cacheRead: 35, cacheWrite: 5 });
    expect(rec.answerCheck).toEqual({ input: 90, output: 10, cacheRead: 30, cacheWrite: 3, verdict: "fix" });
  });

  it("names the verification kind on the result and the record when the run has one", async () => {
    let found: any;
    mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setUsage({ contextTokens: 300, inputTokens: 100, outputTokens: 20, cacheReadTokens: 5, cacheWriteTokens: 2 } as any);
      found = await cb.verifyAnswer!("the question", "", [{ role: "assistant", content: "Done." }], new AbortController().signal);
      return { ok: true, messages: [...config.history, { role: "assistant", content: "Done." }], attached: config.attached };
    });
    checkRounds();
    const h = { ...handle(env(true, "singleCheck")), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    expect(found).toMatchObject({ verdict: "ok", kind: "singleCheck" });
    expect(recorded(h)[0].answerCheck).toEqual({ input: 90, output: 10, cacheRead: 30, cacheWrite: 3, verdict: "ok", kind: "singleCheck" });
  });

  it("leaves the kind out when the run names none, the shape older records have", async () => {
    let found: any;
    mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      found = await cb.verifyAnswer!("the question", "", [{ role: "assistant", content: "Done." }], new AbortController().signal);
      return { ok: true, messages: [...config.history, { role: "assistant", content: "Done." }], attached: config.attached };
    });
    checkRounds();
    const h = { ...handle(env(true)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    expect(found).not.toHaveProperty("kind");
    expect(recorded(h)[0].answerCheck).not.toHaveProperty("kind");
  });

  it("counts the turn on verification alone when the reply gave no counts", async () => {
    mockRunTurn.mockReset().mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      await cb.verifyAnswer!("the question", "", [{ role: "assistant", content: "Done." }], new AbortController().signal);
      return { ok: true, messages: [...config.history, { role: "assistant", content: "Done." }], attached: config.attached };
    });
    checkRounds();
    const h = { ...handle(env(true)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    expect(recorded(h)).toEqual([expect.objectContaining({ input: 90, output: 10, answerCheck: expect.objectContaining({ verdict: "ok" }) })]);
  });

  it("a verification that failed adds nothing", async () => {
    turnWithCheck();
    mockStream.mockRejectedValue(new Error("network"));
    const h = { ...handle(env(true)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    const [rec] = recorded(h);
    expect(rec).toMatchObject({ input: 100, output: 20, cacheRead: 5, cacheWrite: 2 });
    expect(rec.answerCheck).toBeUndefined();
  });

  it("a verification that was stopped adds nothing", async () => {
    const stop = new AbortController();
    turnWithCheck(() => stop.signal);
    checkRounds();
    mockRunTool.mockImplementation(async () => {
      stop.abort();
      return { result: "file text" };
    });
    const h = { ...handle(env(true)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    const [rec] = recorded(h);
    expect(rec).toMatchObject({ input: 100, output: 20, cacheRead: 5, cacheWrite: 2 });
    expect(rec.answerCheck).toBeUndefined();
  });

  it("with the setting off nothing changes", async () => {
    turnWithCheck();
    const h = { ...handle(env(false)), recordUsage: vi.fn() };
    await makeReply(h)("the question", []);
    expect(mockStream).not.toHaveBeenCalled();
    const [rec] = recorded(h);
    expect(rec).toMatchObject({ input: 100, output: 20, cacheRead: 5, cacheWrite: 2 });
    expect(rec).not.toHaveProperty("answerCheck");
  });
});
