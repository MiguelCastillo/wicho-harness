import { describe, it, expect, vi, beforeEach } from "vitest";
import { testHost } from "../../__tests__/testHost.ts";
import type { BackgroundJob, ChatMessage, Session } from "../../types/index";
import type { RunTurnCallbacks, RunTurnConfig } from "../agent";
import type { RunnerEnv, RunnerHandle } from "../runnerTypes";

const { mockRunTurn, mockListModels, mockRename, mockName } = vi.hoisted(() => ({
  mockRunTurn: vi.fn(),
  mockListModels: vi.fn(),
  mockRename: vi.fn(),
  mockName: vi.fn(),
}));

vi.mock("../../api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../api")>();
  return { ...actual, listModels: mockListModels, renameSession: mockRename };
});
vi.mock("../agent", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../agent")>();
  return { ...actual, runTurn: mockRunTurn };
});
vi.mock("../sessionNaming", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../sessionNaming")>();
  return { ...actual, askForSessionName: mockName };
});

import { attachedPaths, makeReply } from "../runnerReply";
import { replyWindow, requestCount } from "../toolResults";

// No model and no server: runTurn is a mock that reports through the callbacks
// the way the real one does. The handle is a bare session in a variable.

const env = {
  connector: { id: "c", kind: "openai", api: "openai-chat" } as any,
  model: "m",
  models: [],
  toolContext: { definitions: [{ name: "t" }], checkCommands: {}, systemPrompt: "sys", update: "ctx" } as any,
  host: testHost, toolsOn: true,
  modelOptions: {},
} as RunnerEnv;

function makeHandle(patch: Partial<Session> = {}) {
  let session: Session = {
    id: "a",
    title: "a",
    model: "m",
    messages: [],
    contextStart: 0,
    workingDir: "/work",
    attachments: [{ path: "/docs", kind: "folder", source: "user" } as any, { path: "/work/x.txt", kind: "file", source: "user" } as any],
    usage: null,
    failed: null,
    plan: [{ id: "s1", text: "One", status: "running" }],
    ...patch,
  };
  const askUser = vi.fn();
  const setError = vi.fn();
  const setAbort = vi.fn();
  const readImage = vi.fn();
  const handle: RunnerHandle = {
    sessionId: "a",
    env,
    getSession: () => session,
    edit: (fn) => {
      session = fn(session);
    },
    setError,
    setAbort,
    askUser,
    planRunningRef: { current: true },
    planRef: {
      get current() {
        return session.plan;
      },
      set current(plan) {
        session = { ...session, plan };
      },
    },
    readImage,
  };
  return { handle, session: () => session, askUser, setError, setAbort, readImage };
}

const user = (content: string): ChatMessage => ({ role: "user", content });
const assistant = (content: string): ChatMessage => ({ role: "assistant", content });

// A turn that streams one reply and finishes.
function okTurn(seen?: { failedDuring?: (string | null)[] }, session?: () => Session) {
  mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
    cb.setError(null);
    cb.setFailed(null);
    const c = new AbortController();
    cb.setAbort(c);
    seen?.failedDuring?.push(session!().failed);
    const messages = [...config.forgotten, ...config.history, user(config.text), assistant("Done.")];
    cb.setMessages(messages);
    cb.setUsage({ contextTokens: 42, promptTokens: 40 });
    cb.setAbort(null);
    return { ok: true, messages, attached: config.attached };
  });
}

beforeEach(() => {
  mockRunTurn.mockReset();
  mockListModels.mockReset().mockResolvedValue([{ id: "m", status: "loaded" }]);
  mockRename.mockReset().mockResolvedValue({});
  mockName.mockReset().mockResolvedValue(null);
});

describe("attachedPaths", () => {
  it("lists the attachments in order, with no working directory among them", () => {
    expect(
      attachedPaths([
        { path: "/a/f.txt", kind: "file", source: "user" } as any,
        { path: "/a", kind: "folder", source: "user" } as any,
      ]),
    ).toEqual(["/a/f.txt", "/a"]);
  });
});

describe("makeReply", () => {
  it("writes what the turn reports into the session", async () => {
    const h = makeHandle();
    const seen = { failedDuring: [] as (string | null)[] };
    okTurn(seen, h.session);
    const reply = makeReply(h.handle);

    const result = await reply("Do step one", [user("earlier")], { planStep: "s1" });

    expect(result.ok).toBe(true);
    expect(result.messages.map((m) => m.content)).toEqual(["earlier", "Do step one", "Done."]);
    expect(h.session().messages).toEqual(result.messages);
    expect(h.session().usage).toEqual({ contextTokens: 42, promptTokens: 40 });
    // Saved as interrupted while the request was in flight, clear afterwards.
    expect(seen.failedDuring).toEqual(["interrupted"]);
    expect(h.session().failed).toBeNull();
    // The request controller reaches the runner, then is cleared.
    expect(h.setAbort.mock.calls.map((c) => c[0] !== null)).toEqual([true, false]);
  });

  it("leaves a side question out of a step's history, and keeps it in the session", async () => {
    const h = makeHandle();
    okTurn();
    const side = { ...user("what is it doing?"), aside: true };
    const sideAnswer = { ...assistant("Editing a file."), aside: true };
    const before = [user("request"), side, sideAnswer, assistant("working")];

    const result = await makeReply(h.handle)("Go", before, { planStep: "s1" });

    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    expect(config.history.map((m) => m.content)).toEqual(["request", "working"]);
    // The step's result is the plan's own list; the session has the question back in place.
    expect(result.messages.map((m) => m.content)).toEqual(["request", "working", "Go", "Done."]);
    expect(h.session().messages.map((m) => m.content)).toEqual([
      "request", "what is it doing?", "Editing a file.", "working", "Go", "Done.",
    ]);
  });

  it("gives a chat turn after the plan the side questions as context", async () => {
    const h = makeHandle();
    okTurn();
    const side = { ...user("what is it doing?"), aside: true };
    const sideAnswer = { ...assistant("Editing a file."), aside: true };

    await makeReply(h.handle)("Thanks", [user("request"), side, sideAnswer, assistant("done")]);

    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    expect(config.history.map((m) => m.content)).toEqual(["request", "what is it doing?", "Editing a file.", "done"]);
  });

  it("sends the step's history and the session's settings to runTurn", async () => {
    const h = makeHandle({ contextStart: 1 });
    okTurn();
    await makeReply(h.handle)("Go", [user("old"), user("kept")], { planStep: "s1", from: 0 });

    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    // `from` can't go before the session's own start; the rest is forgotten.
    expect(config.history.map((m) => m.content)).toEqual(["kept"]);
    expect(config.forgotten.map((m) => m.content)).toEqual(["old"]);
    expect(config).toMatchObject({
      connectorId: "c",
      kind: "openai",
      api: "openai-chat",
      model: "m",
      toolsOn: true,
      planning: false,
      planStep: "s1",
      systemPrompt: "sys",
      toolContextUpdate: "ctx",
      seenUpdate: "",
      workingDir: "/work",
      attached: ["/docs", "/work/x.txt"],
      chatId: "a",
      text: "Go",
    });
  });

  it("reads the new message's image refs, once each, and tolerates a missing file", async () => {
    const h = makeHandle();
    okTurn();
    h.readImage.mockImplementation(async (_sid: string, id: string) => {
      if (id === "gone") throw new Error("ENOENT");
      return Buffer.from(id);
    });
    const refs = [
      { id: "new1", mediaType: "image/png" },
      { id: "gone", mediaType: "image/png" },
    ];
    const history = [{ ...user("earlier"), images: [{ id: "new1", mediaType: "image/png" }] }];
    const result = await makeReply(h.handle)("look", history, { images: refs });

    expect(result.ok).toBe(true);
    expect(h.readImage).toHaveBeenCalledWith("a", "new1");
    expect(h.readImage).toHaveBeenCalledWith("a", "gone");
    // "new1" is in both history and the new message: read once.
    expect(h.readImage.mock.calls.filter((c) => c[1] === "new1")).toHaveLength(1);
    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    expect(config.images).toEqual(refs);
    expect(config.imagesBase64).toEqual({ new1: Buffer.from("new1").toString("base64") });
  });

  it("fixes the prompt directory from the working directory, once", async () => {
    const h = makeHandle();
    okTurn();
    const reply = makeReply(h.handle);
    await reply("one", []);
    expect(h.session().promptDir).toBe("/work");

    // The working directory changes later; the prompt directory stays.
    h.handle.edit((s) => ({ ...s, workingDir: "/other" }));
    await reply("two", []);
    expect(h.session().promptDir).toBe("/work");

    // No folder at the first reply: null, and it stays null.
    const bare = makeHandle({ workingDir: null });
    await makeReply(bare.handle)("one", []);
    expect(bare.session().promptDir).toBeNull();
  });

  it("loads the folder's instructions after a cancelled first reply and a mid-chat folder change", async () => {
    const withProject = (project: unknown): RunnerEnv =>
      ({ ...env, toolContext: { ...env.toolContext, projectInstructions: project } }) as RunnerEnv;

    // The first reply starts with no folder, and is cancelled: the fixes
    // happen at the reply's start, before the request, so both stand fixed
    // as "none" afterwards (the bug: the instructions then never load).
    const h = makeHandle({ workingDir: null, attachments: [], persona: "Builder" });
    h.handle.env = withProject(null);
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setAbort(new AbortController());
      cb.setFailed("interrupted");
      cb.setAbort(null);
      return { ok: false, messages: [user(config.text)], attached: [], error: "interrupted" };
    });
    const reply = makeReply(h.handle);
    const first = await reply("go", []);
    expect(first.ok).toBe(false);
    expect(h.session().promptDir).toBeNull();
    expect(h.session().projectInstructions).toBeNull();
    expect(h.session().persona).toBe("Builder");

    // The user sets a folder mid-chat: the page unfreezes the prompt's folder
    // and the instructions (frontend/sessionFolder folderChangeUnfreezes), and
    // the tool context now carries the folder's instructions file.
    h.handle.edit((s) => ({ ...s, workingDir: "/chosen", promptDir: undefined, projectInstructions: undefined }));
    h.handle.env = withProject({ file: "AGENTS.md", text: "Be kind." });

    okTurn();
    await reply("again", []);
    // The next reply rebuilds the prompt: the new folder is fixed, and the
    // instructions file is loaded into the session.
    expect(h.session().promptDir).toBe("/chosen");
    expect(h.session().projectInstructions).toEqual({ file: "AGENTS.md", text: "Be kind." });
    // The persona stays the one the chat started with.
    expect(h.session().persona).toBe("Builder");
    // And the folder the next request runs in is the new one.
    expect(mockRunTurn.mock.calls[1][0]).toMatchObject({ workingDir: "/chosen" });
  });

  it("saves the prompt's persona by name at the first reply, and never changes it", async () => {
    const withPersona = (name: string): RunnerEnv => ({ ...env, toolContext: { ...env.toolContext, persona: name } });
    const h = makeHandle();
    okTurn();
    h.handle.env = withPersona("Builder");
    const reply = makeReply(h.handle);
    await reply("one", []);
    expect(h.session().persona).toBe("Builder");

    // The default changes later; the chat keeps the persona it started with.
    h.handle.env = withPersona("Reviewer");
    await reply("two", []);
    expect(h.session().persona).toBe("Builder");

    // A persona chosen on the empty chat is kept, not replaced by the default.
    const chosen = makeHandle({ persona: "Reviewer" });
    chosen.handle.env = withPersona("Builder");
    await makeReply(chosen.handle)("one", []);
    expect(chosen.session().persona).toBe("Reviewer");
  });

  it("fixes the persona's text at the first reply, until a compaction resets it", async () => {
    const withText = (personaText: string | undefined): RunnerEnv => ({ ...env, toolContext: { ...env.toolContext, personaText } });
    const h = makeHandle();
    okTurn();
    h.handle.env = withText("Look, don't touch.");
    const reply = makeReply(h.handle);
    await reply("one", []);
    expect(h.session().personaText).toBe("Look, don't touch.");

    // The file was edited since: the chat keeps the text its prompt has.
    h.handle.env = withText("Edited.");
    await reply("two", []);
    expect(h.session().personaText).toBe("Look, don't touch.");

    // A server that predates personas sends no text: nothing is fixed.
    const older = makeHandle();
    older.handle.env = withText(undefined);
    await makeReply(older.handle)("one", []);
    expect(older.session().personaText).toBeUndefined();

    // A finished compaction keeps every message, moves the history start to the
    // request for the summary, and resets personaText: the next reply fixes it again.
    const kept = [user("a"), assistant("b"), { ...user("summarize"), compaction: true }, { ...assistant("The summary."), compaction: true }];
    const compacted = makeHandle({ personaText: undefined, messages: kept, contextStart: 2 });
    compacted.handle.env = withText("Edited.");
    await makeReply(compacted.handle)("three", kept.slice(2));
    expect(compacted.session().personaText).toBe("Edited.");
  });

  it("passes no cut to the turn and saves none: each request decides its own from its history", async () => {
    // Two earlier replies of ten 6k-character reads each: 30k tokens, past the
    // start line of a 30,000 window. The cut is the requests' to decide
    // (requestCount in toolResults.ts), the same as a plan step's.
    const reads: ChatMessage[] = [];
    for (let r = 0; r < 2; r++) {
      reads.push(user(`message ${r}`));
      for (let i = 0; i < 10; i++) {
        const id = `c${r}${i}`;
        reads.push({ role: "assistant", content: "", toolCalls: [{ id, name: "read_file", arguments: "{}" }] });
        reads.push({ role: "tool", content: "x".repeat(6_000), toolCallId: id });
      }
      reads.push({ role: "assistant", content: `reply ${r}` });
    }
    let passed: RunTurnConfig | undefined;
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      passed = config;
      cb.setUsage({ contextTokens: 10, inputTokens: 10 });
      return { ok: true, messages: [...config.history, user(config.text)], attached: [] };
    });
    // An old chat still holding a saved cut from before: it is not read.
    const h = makeHandle({ messages: reads, toolResultCut: { from: 0, count: 3, lastRequestAt: Date.now() - 60_000 } } as any);
    h.handle.env = { ...env, models: [{ id: "m", contextSize: 30_000 }] as any[] };
    await makeReply(h.handle)("next", reads);
    expect(passed).toBeDefined();
    expect("clearCount" in passed!).toBe(false);
    expect((h.session() as any).toolResultCut).toEqual({ from: 0, count: 3, lastRequestAt: expect.any(Number) });
    // A new chat gets nothing saved.
    const fresh = makeHandle({ messages: reads });
    fresh.handle.env = h.handle.env;
    await makeReply(fresh.handle)("next", reads);
    expect("toolResultCut" in fresh.session()).toBe(false);
  });

  it("sizes one reply's window by the model's context size on every connection, and keeps the fixed one with no size", async () => {
    // One reply that read seven 20k-character files: 5k tokens each, so 35k kept.
    const heavy: ChatMessage[] = [];
    for (let i = 0; i < 7; i++) {
      heavy.push({ role: "assistant", content: "", toolCalls: [{ id: `c${i}`, name: "read_file", arguments: "{}" }] });
      heavy.push({ role: "tool", content: "x".repeat(20_000), toolCallId: `c${i}` });
    }
    let passed: RunTurnConfig | undefined;
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      passed = config;
      cb.setUsage({ contextTokens: 10, inputTokens: 10 });
      return { ok: true, messages: [user(config.text), ...heavy, assistant("done")], attached: [] };
    });
    // What the turn's requests would leave out of the reply, in the window it was given.
    const run = async (kind: string, models: any[]) => {
      const h = makeHandle({ messages: [] });
      h.handle.env = { ...env, connector: { ...env.connector, kind } as any, models };
      await makeReply(h.handle)("go", []);
      return requestCount([user("go"), ...heavy], replyWindow(passed!.contextSize));
    };
    const big = [{ id: "m", contextSize: 196_608 }] as any[];
    // llama.cpp, size known: the size goes on, and 35k is under the start line (157,286), so nothing is cut.
    expect(await run("llama", big)).toBe(0);
    expect(passed!.contextSize).toBe(196_608);
    // Size unknown, or the model not in the list: the lines' caps (160,000), still nothing cut.
    expect(await run("llama", [])).toBe(0);
    expect(passed!.contextSize).toBeUndefined();
    expect(await run("llama", [{ id: "m" }] as any[])).toBe(0);
    expect(passed!.contextSize).toBeUndefined();
    // Claude: the same size goes on, and the same window applies.
    expect(await run("anthropic", big)).toBe(0);
    expect(passed!.contextSize).toBe(196_608);
    // Claude with no size in the models list: the caps too.
    expect(await run("anthropic", [{ id: "m" }] as any[])).toBe(0);
    expect(passed!.contextSize).toBeUndefined();
    // A smaller size cuts sooner on both: 80% of 40,000 is 32,000, so a 35k reply is cut.
    const small = [{ id: "m", contextSize: 40_000 }] as any[];
    expect(await run("llama", small)).toBe(await run("anthropic", small));
    expect(await run("anthropic", small)).toBeGreaterThan(0);
    // A host that can't say whether the connection clears here changes nothing: the window does not depend on it.
    const h = makeHandle({ messages: [] });
    h.handle.env = { ...env, models: big, host: { ...testHost, clearsToolResultsHere: undefined } };
    await makeReply(h.handle)("go", []);
    expect(passed!.contextSize).toBe(196_608);
  });

  it("after a plan finishes, a chat message carries one report per step and the saved chat keeps every step message", async () => {
    const planChat: ChatMessage[] = [user("plan please")];
    for (const step of ["s1", "s2"]) {
      planChat.push({ ...user(`Do step ${step}`), planStep: step });
      planChat.push({ role: "assistant", content: "", toolCalls: [{ id: `c-${step}`, name: "read_file", arguments: "{}" }], planStep: step });
      planChat.push({ role: "tool", content: "x".repeat(100), toolCallId: `c-${step}`, planStep: step });
      planChat.push({ role: "assistant", content: `done ${step}`, planStep: step });
    }
    planChat.push(assistant("The plan is done."));
    const configs: RunTurnConfig[] = [];
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      configs.push(config);
      const messages = [...config.history, user(config.text)];
      cb.setMessages(messages);
      return { ok: true, messages, attached: [] };
    });
    const plan = [
      { id: "s1", text: "One", summary: "First thing", status: "done", note: "went fine" },
      { id: "s2", text: "Two", status: "done" },
    ] as any;
    const h = makeHandle({ messages: planChat, plan });
    await makeReply(h.handle)("what next?", planChat);
    const reports = configs[0].stepReports!;
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
    expect(reports[0].text).toContain("First thing");
    expect(reports[0].text).toContain("went fine");
    expect(reports[0].text).toContain("done s1");
    expect(reports[1].text).toContain("done s2");
    // The turn's history and the saved chat still hold every step message.
    expect(configs[0].history).toEqual(planChat);
    const saved = h.session().messages;
    for (const m of planChat) expect(saved).toContainEqual(m);
    expect(saved.filter((m) => m.planStep)).toHaveLength(8);

    // A plan step gets none; a compaction gets the same reports as a chat
    // message; a chat while the plan runs gets none.
    await makeReply(makeHandle({ messages: planChat, plan }).handle)("Do step s2", planChat, { planStep: "s2" });
    expect(configs[1].stepReports).toBeUndefined();
    await makeReply(makeHandle({ messages: planChat, plan }).handle)("summarize", planChat, { compact: true });
    expect(configs[2].stepReports).toEqual(reports);
    const running = [{ id: "s1", text: "One", status: "done" }, { id: "s2", text: "Two", status: "running" }] as any;
    await makeReply(makeHandle({ messages: planChat, plan: running }).handle)("what next?", planChat);
    expect(configs[3].stepReports).toBeUndefined();
  });

  it("an older plan's steps go as reports while a new plan is pending or running, and the saved chat keeps them", async () => {
    const planChat: ChatMessage[] = [user("plan please")];
    for (const step of ["s1", "s2"]) {
      planChat.push({ ...user(`Do step ${step}`), planStep: step });
      planChat.push({ role: "assistant", content: "", toolCalls: [{ id: `c-${step}`, name: "read_file", arguments: "{}" }], planStep: step });
      planChat.push({ role: "tool", content: "x".repeat(100), toolCallId: `c-${step}`, planStep: step });
      planChat.push({ role: "assistant", content: `done ${step}`, planStep: step });
    }
    planChat.push(assistant("The plan is done."), user("now another plan"), assistant("Here it is."));
    const configs: RunTurnConfig[] = [];
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      configs.push(config);
      const messages = [...config.history, user(config.text)];
      cb.setMessages(messages);
      return { ok: true, messages, attached: [] };
    });
    const pastPlans = [
      {
        steps: [
          { id: "s1", text: "One", status: "done", note: "went fine" },
          { id: "s2", text: "Two", status: "done" },
        ],
        anchor: null,
        summary: "Fix the bug",
      },
    ] as any;
    const pending = [{ id: "n1", text: "New one", status: "pending" }, { id: "n2", text: "New two", status: "pending" }] as any;
    const h = makeHandle({ messages: planChat, plan: pending, pastPlans });
    await makeReply(h.handle)("what next?", planChat);
    const reports = configs[0].stepReports!;
    expect(reports.map((r) => r.stepId)).toEqual(["s1", "s2"]);
    expect(reports[0].text).toContain('Earlier plan ("Fix the bug")');
    expect(reports[0].text).toContain("went fine");
    expect(reports[1].text).toContain("done s2");
    // The turn's history and the saved chat still hold every step message.
    expect(configs[0].history).toEqual(planChat);
    const saved = h.session().messages;
    for (const m of planChat) expect(saved).toContainEqual(m);
    expect(saved.filter((m) => m.planStep)).toHaveLength(8);

    // The new plan running, with its first step's messages in the history:
    // the older plan is still reported, the running plan's steps are not.
    const runningChat: ChatMessage[] = [
      ...planChat,
      { ...user("Do step n1"), planStep: "n1" },
      { role: "assistant", content: "done n1", planStep: "n1" },
    ];
    const running = [{ id: "n1", text: "New one", status: "done" }, { id: "n2", text: "New two", status: "running" }] as any;
    await makeReply(makeHandle({ messages: runningChat, plan: running, pastPlans }).handle)("how is it going?", runningChat);
    expect(configs[1].stepReports!.map((r) => r.stepId)).toEqual(["s1", "s2"]);

    // A plan step still gets none; a compaction gets the older plan's
    // reports, as a chat message does.
    await makeReply(makeHandle({ messages: runningChat, plan: running, pastPlans }).handle)("Do step n2", runningChat, { planStep: "n2" });
    expect(configs[2].stepReports).toBeUndefined();
    await makeReply(makeHandle({ messages: runningChat, plan: running, pastPlans }).handle)("summarize", runningChat, { compact: true });
    expect(configs[3].stepReports).toEqual(configs[1].stepReports);
  });

  it("only sends a context update the model hasn't seen", async () => {
    const h = makeHandle();
    okTurn();
    await makeReply(h.handle)("go", [{ ...user("first"), update: "ctx" }]);
    expect((mockRunTurn.mock.calls[0][0] as RunTurnConfig).seenUpdate).toBe("ctx");
  });

  it("tells the model how the chat's threads ended, in the context update", async () => {
    const h = makeHandle({
      threads: [{ sessionId: "c", summary: "Move the runners", anchor: null, status: "done", report: { text: "All steps passed.", at: 1 } }],
    });
    okTurn();
    await makeReply(h.handle)("go", []);
    const update = (mockRunTurn.mock.calls[0][0] as RunTurnConfig).toolContextUpdate;
    expect(update).toContain("ctx");
    expect(update).toContain("- done: Move the runners");
    expect(update).toContain("Report: All steps passed.");
  });

  describe("ended background jobs in the context update", () => {
    const job = (id: string, o: Partial<BackgroundJob> = {}): BackgroundJob => ({
      id, command: "npm test", cwd: "/work", status: "done", exitCode: 0, signal: null,
      startedAt: 1, endedAt: 2, owner: { serverId: "s", pid: 1 }, tail: "ok", ...o,
    });
    const config = (i: number) => mockRunTurn.mock.calls[i][0] as RunTurnConfig;

    it("reports an ended job once, after the rest, and never a running one", async () => {
      okTurn();
      const jobs = [job("job-ended"), job("job-running", { status: "running", exitCode: null, endedAt: null, tail: undefined })];
      await makeReply(makeHandle({ jobs }).handle)("go", [{ ...user("first"), update: "ctx" }]);
      const first = config(0).toolContextUpdate;
      expect(first.startsWith("ctx\n\n")).toBe(true);
      expect(first).toContain("- job-ended ($ npm test): ended, exit code 0");
      expect(first).not.toContain("job-running");
      // Sent: the next update leaves it out, and compares equal to the one seen without it.
      const history = [{ ...user("first"), update: "ctx" }, { ...user("go"), update: first }];
      await makeReply(makeHandle({ jobs, messages: history }).handle)("again", history);
      expect(config(1).toolContextUpdate).toBe("ctx");
      expect(config(1).seenUpdate).toBe("ctx");
    });

    it("asks the host to mark lost jobs first, and goes on when it can't", async () => {
      okTurn();
      const h = makeHandle({ jobs: [job("job-x", { status: "running", exitCode: null, endedAt: null, tail: undefined })] });
      const settleJobs = vi.fn(async (id: string) => {
        h.handle.edit((s) => ({ ...s, jobs: s.jobs!.map((j) => ({ ...j, status: "lost" as const })) }));
        expect(id).toBe("a");
      });
      await makeReply({ ...h.handle, env: { ...env, host: { ...testHost, settleJobs } } })("go", []);
      expect(settleJobs).toHaveBeenCalledTimes(1);
      expect(config(0).toolContextUpdate).toContain("- job-x ($ npm test): lost");
      const failing = vi.fn(async () => Promise.reject(new Error("not saved")));
      await makeReply({ ...makeHandle().handle, env: { ...env, host: { ...testHost, settleJobs: failing } } })("go", []);
      expect(config(1).toolContextUpdate).toBe("ctx");
    });
  });

  it("hands asks to the runner, and the runner's own refs to the turn", async () => {
    const h = makeHandle();
    okTurn();
    await makeReply(h.handle)("go", []);
    const cb = mockRunTurn.mock.calls[0][1] as RunTurnCallbacks;
    expect(cb.askUser).toBe(h.askUser);
    expect(cb.setError).toBe(h.setError);
    expect(cb.planRunningRef).toBe(h.handle.planRunningRef);
    expect(cb.planRef).toBe(h.handle.planRef);
  });

  it("keeps a failure after the request ends", async () => {
    const h = makeHandle();
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setAbort(new AbortController());
      cb.setFailed("boom");
      cb.setAbort(null);
      return { ok: false, messages: [user(config.text)], attached: [], error: "boom" };
    });
    const result = await makeReply(h.handle)("go", []);
    expect(result).toMatchObject({ ok: false, error: "boom" });
    expect(h.session().failed).toBe("boom");
  });

  it("keeps the reason when the turn throws before handling its own error", async () => {
    const h = makeHandle({ plan: undefined });
    mockRunTurn.mockImplementation(async (_config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setAbort(new AbortController());
      throw new Error("Anthropic overloaded");
    });
    await expect(makeReply(h.handle)("go", [])).rejects.toThrow("overloaded");
    // Not left as "interrupted": the saved session says why.
    expect(h.session().failed).toBe("Error: Anthropic overloaded");
  });

  it("writes plan, todos, attachments and past plans into the session", async () => {
    const h = makeHandle();
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      const todo = { id: "t1", summary: "Later", description: "", context: "", status: "open" as const, createdAt: 1 };
      cb.changeTodos([todo]);
      expect(cb.todosRef.current).toEqual([todo]);
      cb.attach({ path: "/new", kind: "file", source: "request" });
      cb.attach({ path: "/new", kind: "file", source: "request" });
      cb.setPastPlans((p) => [...p, { steps: [], anchor: null }]);
      cb.setPlanProposal([{ id: "old", text: "Old", status: "pending" }], { reason: "first", stepId: null });
      // A newer proposal replaces the older one, and its note goes with it.
      cb.setPlanProposal([{ id: "p", text: "P", status: "pending" }], { reason: "Needs a test", stepId: "s1" });
      cb.setPlanAnchor("call_1");
      cb.setPlanContext("ctx");
      cb.setPlanSummary("sum");
      cb.changePlan([{ id: "s1", text: "One", status: "done" }]);
      return { ok: true, messages: [user(config.text)], attached: [] };
    });
    await makeReply(h.handle)("go", []);
    const s = h.session();
    expect(s.todos?.map((t) => t.id)).toEqual(["t1"]);
    expect(s.attachments.filter((a) => a.path === "/new")).toHaveLength(1);
    expect(s.pastPlans).toHaveLength(1);
    expect(s.planProposal?.map((p) => p.id)).toEqual(["p"]);
    expect(s.planProposalNote).toEqual({ reason: "Needs a test", stepId: "s1" });
    expect([s.planAnchor, s.planContext, s.planSummary]).toEqual(["call_1", "ctx", "sum"]);
    expect(s.plan?.[0].status).toBe("done");
  });

  // The model may ask for a folder to read (a 'Model asked' attachment). That
  // is access to read it, never a change of where relative paths start.
  it("adds what the model asked for as an attachment and never changes the working directory", async () => {
    const h = makeHandle();
    const dirs: (string | null | undefined)[] = [];
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.attach({ path: "/asked", kind: "folder", source: "request" });
      dirs.push(h.session().workingDir);
      return { ok: true, messages: [user(config.text)], attached: [] };
    });
    await makeReply(h.handle)("go", []);
    const s = h.session();
    expect(s.attachments.map((a) => [a.path, a.source])).toEqual([["/docs", "user"], ["/work/x.txt", "user"], ["/asked", "request"]]);
    expect(dirs).toEqual(["/work"]);
    expect(s.workingDir).toBe("/work");
    // The folder it asked for is not the prompt's folder either.
    expect(s.promptDir).toBe("/work");
  });

  // The other way a folder arrives: the user ticked "Make it the working
  // directory" in the find-this-folder prompt (see Picked).
  it("sets the working directory when the user chose a folder as one, and only in a chat with none", async () => {
    const bare = makeHandle({ workingDir: null, attachments: [] });
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setWorkingDir("/chosen");
      return { ok: true, messages: [user(config.text)], attached: [] };
    });
    await makeReply(bare.handle)("go", []);
    expect(bare.session().workingDir).toBe("/chosen");
    // It is not also an attachment, and the prompt's folder stays what it was at the first reply.
    expect(bare.session().attachments).toEqual([]);
    expect(bare.session().promptDir).toBeNull();
    // The next reply starts in it.
    await makeReply(bare.handle)("again", []);
    expect(mockRunTurn.mock.calls[1][0]).toMatchObject({ workingDir: "/chosen", attached: [] });

    // A chat that has one keeps it.
    const set = makeHandle();
    await makeReply(set.handle)("go", []);
    expect(set.session().workingDir).toBe("/work");
  });

  it("keeps a chat with no working directory without one when the model asks for a folder", async () => {
    const h = makeHandle({ workingDir: null, attachments: [] });
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.attach({ path: "/asked", kind: "folder", source: "request" });
      return { ok: true, messages: [user(config.text)], attached: [] };
    });
    await makeReply(h.handle)("go", []);
    expect(h.session().workingDir).toBeNull();
    expect(h.session().promptDir).toBeNull();
    expect(h.session().attachments.map((a) => a.path)).toEqual(["/asked"]);
    // The next turn still has no working directory, with the folder attached.
    await makeReply(h.handle)("again", []);
    expect(mockRunTurn.mock.calls[1][0]).toMatchObject({ workingDir: null, attached: ["/asked"] });
  });

  it("sends nothing and sets the error when the model isn't loaded", async () => {
    mockListModels.mockResolvedValue([{ id: "m", status: "unloaded" }]);
    const h = makeHandle();
    const before = [user("earlier")];
    const result = await makeReply(h.handle)("go", before, { planStep: "s1" });
    expect(result).toEqual({ ok: false, messages: before });
    expect(mockRunTurn).not.toHaveBeenCalled();
    expect(h.setError).toHaveBeenCalledWith(expect.stringContaining("isn't loaded"));
    expect(h.session().promptDir).toBeUndefined();
  });

  it("says the model is still loading, when it is", async () => {
    mockListModels.mockResolvedValue([{ id: "m", status: "loading" }]);
    const h = makeHandle();
    expect((await makeReply(h.handle)("go", [])).ok).toBe(false);
    expect(mockRunTurn).not.toHaveBeenCalled();
    expect(h.setError).toHaveBeenCalledWith(expect.stringContaining("still loading"));
  });

  it("goes ahead when the server can't say whether the model is loaded", async () => {
    mockListModels.mockRejectedValue(new Error("down"));
    const h = makeHandle();
    okTurn();
    expect((await makeReply(h.handle)("go", [])).ok).toBe(true);
  });

  it("fails without a connector", async () => {
    const h = makeHandle();
    h.handle.env = { ...env, connector: null };
    const result = await makeReply(h.handle)("go", []);
    expect(result.ok).toBe(false);
    expect(mockRunTurn).not.toHaveBeenCalled();
  });

  describe("usage log", () => {
    const twoRequests = () =>
      mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
        cb.setUsage({ contextTokens: 10, inputTokens: 10, outputTokens: 5, cacheReadTokens: 100, clearedResults: 4, clearedTokens: 9000 });
        cb.setUsage({ contextTokens: 30, inputTokens: 20, outputTokens: 7, cacheWriteTokens: 3, clearedResults: 4, clearedTokens: 9000, rereads: 1 });
        return { ok: true, messages: [user(config.text)], attached: [] };
      });

    it("records one line for a finished turn, summed over its requests", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      h.handle.env = { ...env, connector: { ...env.connector!, name: "Local llama" } };
      twoRequests();
      await makeReply(h.handle)("go", []);
      expect(recordUsage).toHaveBeenCalledTimes(1);
      expect(recordUsage).toHaveBeenCalledWith({
        sessionId: "a", provider: "Local llama", model: "m", input: 30, output: 12, cacheRead: 100, cacheWrite: 3,
        clearedResults: 8, clearedTokens: 18000, rereads: 1, thinkingReads: 0,
        // The size at the turn's last request: what the compaction cap is about.
        contextTokens: 30,
        // A chat message: no plan step.
        round: "chat",
      });
    });

    it("sums the read-backs of dropped thinking over the turn's requests", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      mockRunTurn.mockImplementation(async (_config: RunTurnConfig, cb: RunTurnCallbacks) => {
        cb.setUsage({ contextTokens: 10, inputTokens: 10, outputTokens: 5, thinkingReads: 1 });
        cb.setUsage({ contextTokens: 30, inputTokens: 20, outputTokens: 7, thinkingReads: 2 });
        return { ok: true, messages: [user(_config.text)], attached: [] };
      });
      await makeReply(h.handle)("go", []);
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ thinkingReads: 3 }));
    });

    it("marks a compaction turn", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      twoRequests();
      await makeReply(h.handle)("summarize", [], { compact: true });
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ compaction: true, contextTokens: 30, round: "compaction" }));
      expect(recordUsage.mock.calls[0][0]).not.toHaveProperty("step");
      await makeReply(h.handle)("go", []);
      expect(recordUsage.mock.calls[1][0]).not.toHaveProperty("compaction");
    });

    it("says which plan step a step's line belongs to, counting from 1", async () => {
      const plan = [
        { id: "n1", text: "One", status: "done" },
        { id: "n2", text: "Two", status: "running" },
      ] as any;
      const h = makeHandle({ plan });
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      twoRequests();
      await makeReply(h.handle)("Do step 2", [], { planStep: "n2" });
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ round: "step", step: 2 }));
      expect(recordUsage.mock.calls[0][0]).not.toHaveProperty("compaction");
      // A retry of the same step is a step line again, with the same number.
      await makeReply(h.handle)("Retry step 2", [], { planStep: "n2" });
      expect(recordUsage.mock.calls[1][0]).toMatchObject({ round: "step", step: 2 });
    });

    it("writes a step's own compaction as a compaction line with the step's number, apart from the step's line", async () => {
      const plan = [
        { id: "n1", text: "One", status: "done" },
        { id: "n2", text: "Two", status: "running" },
      ] as any;
      const h = makeHandle({ plan });
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
        cb.setUsage({ contextTokens: 10, inputTokens: 10, outputTokens: 5 });
        cb.setUsage({ contextTokens: 90, inputTokens: 40, outputTokens: 6, cacheReadTokens: 50 }, "compaction");
        cb.setUsage({ contextTokens: 30, inputTokens: 20, outputTokens: 7 });
        return { ok: true, messages: [user(config.text)], attached: [] };
      });
      await makeReply(h.handle)("Do step 2", [], { planStep: "n2" });
      expect(recordUsage).toHaveBeenCalledTimes(2);
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ round: "compaction", compaction: true, step: 2, input: 40, output: 6, cacheRead: 50, contextTokens: 90 }));
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ round: "step", step: 2, input: 30, output: 12, cacheRead: 0, contextTokens: 30 }));
      const stepLine = recordUsage.mock.calls.map((c) => c[0]).find((r) => r.round === "step");
      expect(stepLine).not.toHaveProperty("compaction");
    });

    it("hands the smartTrimming preference to plan step and chat turns alike, and nothing when the run has none", async () => {
      const h = makeHandle();
      h.handle.env = { ...env, smartTrimming: false };
      okTurn();
      await makeReply(h.handle)("Do step", [], { planStep: "s1" });
      expect(mockRunTurn.mock.calls[0][0].smartTrimming).toBe(false);
      await makeReply(h.handle)("hi", []);
      expect(mockRunTurn.mock.calls[1][0].smartTrimming).toBe(false);
      h.handle.env = { ...env };
      await makeReply(h.handle)("hi again", []);
      expect(mockRunTurn.mock.calls[2][0]).not.toHaveProperty("smartTrimming");
      expect(mockRunTurn.mock.calls[2][0]).not.toHaveProperty("stepContext");
    });

    it("leaves the step number out when the plan no longer holds the step", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      twoRequests();
      await makeReply(h.handle)("Do step", [], { planStep: "gone" });
      expect(recordUsage.mock.calls[0][0]).toMatchObject({ round: "step" });
      expect(recordUsage.mock.calls[0][0]).not.toHaveProperty("step");
    });

    it("marks the turn that writes the plan", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      twoRequests();
      await makeReply(h.handle)("plan it", [], { planning: true });
      expect(recordUsage.mock.calls[0][0]).toMatchObject({ round: "planning" });
      expect(recordUsage.mock.calls[0][0]).not.toHaveProperty("step");
    });

    it("counts calls that repeat one from before the history start, and only past a history start", async () => {
      const call = (id: string, path: string): ChatMessage => ({
        role: "assistant",
        content: "",
        toolCalls: [{ id, name: "read_file", arguments: JSON.stringify({ path }) }],
      });
      const old = [user("a"), call("c1", "/a.txt"), assistant("ok"), user("b"), assistant("ok")];
      const repeatTurn = () =>
        mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
          cb.setUsage({ contextTokens: 10, inputTokens: 10, outputTokens: 5 });
          // The turn reads /a.txt again (a repeat) and /b.txt (new).
          const messages = [...config.forgotten, ...config.history, user(config.text), call("c2", "/a.txt"), call("c3", "/b.txt")];
          return { ok: true, messages, attached: [] };
        });
      const recordUsage = vi.fn();
      // History starts at message 3: the call at message 1 was forgotten.
      const h = makeHandle({ messages: old, contextStart: 3 });
      h.handle.recordUsage = recordUsage;
      repeatTurn();
      await makeReply(h.handle)("go", old);
      expect(recordUsage).toHaveBeenCalledWith(expect.objectContaining({ forgottenRereads: 1 }));
      // Nothing was forgotten in a chat whose history starts at the beginning.
      const whole = makeHandle({ messages: old });
      whole.handle.recordUsage = recordUsage;
      await makeReply(whole.handle)("go", old);
      expect(recordUsage.mock.calls[1][0]).not.toHaveProperty("forgottenRereads");
    });

    it("records nothing when the provider gave no counts", async () => {
      const h = makeHandle();
      const recordUsage = vi.fn();
      h.handle.recordUsage = recordUsage;
      okTurn();
      await makeReply(h.handle)("go", []);
      expect(recordUsage).not.toHaveBeenCalled();
    });

    it("still finishes the reply when the log can't be written", async () => {
      const h = makeHandle();
      h.handle.recordUsage = vi.fn().mockRejectedValue(new Error("disk full"));
      twoRequests();
      expect((await makeReply(h.handle)("go", [])).ok).toBe(true);
    });
  });

  describe("naming the session", () => {
    it("names it after the first good reply, in the run's session", async () => {
      mockName.mockResolvedValue("Fix the login");
      const h = makeHandle();
      okTurn();
      await makeReply(h.handle)("go", []);
      expect(mockName).toHaveBeenCalledTimes(1);
      expect(h.session()).toMatchObject({ modelName: "Fix the login", title: "Fix the login" });
    });

    // A rename request that is not waited for can land after the run has
    // ended, as one more write that leaves the page's revision behind: its next
    // save (attaching a folder after the reply) is then refused as stale and
    // dropped. The run saves the name itself, so no request is sent.
    it("sends no rename request to the server, which could write after the run ended", async () => {
      mockName.mockResolvedValue("Fix the login");
      const h = makeHandle();
      okTurn();
      await makeReply(h.handle)("go", []);
      await new Promise((r) => setTimeout(r, 0));
      expect(mockRename).not.toHaveBeenCalled();
    });

    it("doesn't ask when the session has a name, or the reply failed", async () => {
      okTurn();
      const named = makeHandle({ modelName: "Already" });
      await makeReply(named.handle)("go", []);
      expect(mockName).not.toHaveBeenCalled();

      mockRunTurn.mockResolvedValue({ ok: false, messages: [], attached: [] });
      const failed = makeHandle();
      await makeReply(failed.handle)("go", []);
      expect(mockName).not.toHaveBeenCalled();
      expect(failed.session().modelName).toBeUndefined();
    });

    it("keeps the session unnamed when the model gives no name", async () => {
      okTurn();
      const none = makeHandle();
      await makeReply(none.handle)("go", []);
      expect(none.session().modelName).toBeUndefined();
    });

    // A bail must be findable afterwards: the trace goes to the server's log
    // through the handle's logEvent, with the chat's id and plain facts only.
    it("leaves a trace in the log when the naming step bails", async () => {
      const logEvent = vi.fn();
      const h = makeHandle();
      h.handle.logEvent = logEvent;
      // The ask bailed and hands its facts to the trace the reply built.
      mockName.mockImplementation(async (...args: any[]) => {
        args[7]?.({ result: "unparsed", reason: "no-json", answerChars: 3 });
        return null;
      });
      okTurn();
      await makeReply(h.handle)("go", []);
      expect(logEvent).toHaveBeenCalledWith(
        "session.naming",
        expect.objectContaining({ chat: "a", model: "m", result: "unparsed", reason: "no-json" }),
      );
      expect(h.session().modelName).toBeUndefined();
    });

    it("passes no trace when the handle has no logger", async () => {
      const h = makeHandle();
      mockName.mockImplementation(async (...args: any[]) => {
        expect(args[7]).toBeUndefined();
        return "Fix the login";
      });
      okTurn();
      await makeReply(h.handle)("go", []);
      expect(h.session()).toMatchObject({ modelName: "Fix the login", title: "Fix the login" });
    });

    // The parse itself lives in sessionNaming; wired through here, it shows what
    // the reply does with each outcome: a parsed name is stored, a prompt echo
    // (which parses to null) stores nothing.
    it("stores a parsed name, and stores nothing when the answer echoes the prompt", async () => {
      const { namingPrompt, parseNamingAnswer } = await import("../sessionNaming");
      // The reply's messages with no history: what the naming ask receives.
      const prompt = namingPrompt([user("go"), assistant("Done.")]);
      const answer = (raw: string) => parseNamingAnswer(raw, prompt);

      mockName.mockImplementation(async () => answer('{"name": "Fix the login"}'));
      const good = makeHandle();
      okTurn();
      await makeReply(good.handle)("go", []);
      expect(good.session()).toMatchObject({ modelName: "Fix the login", title: "Fix the login" });

      // The model echoed the prompt instead of answering: null, nothing stored.
      mockName.mockImplementation(async () => answer(prompt));
      const echoed = makeHandle();
      okTurn();
      await makeReply(echoed.handle)("go", []);
      expect(mockName).toHaveBeenCalledTimes(2);
      expect(echoed.session().modelName).toBeUndefined();
      expect(echoed.session().title).toBe("a");
    });
  });
});

describe("the stored context breakdown", () => {
  const first = { system: 10, tools: 20, skills: 30, conversation: 40 };
  const second = { system: 11, tools: 20, skills: 0, conversation: 80 };
  const turnWith = (buckets: typeof first) =>
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      const messages = [...config.forgotten, ...config.history, user(config.text), assistant("Done.")];
      cb.setMessages(messages);
      cb.setUsage({ contextTokens: 500, buckets, scale: 1.8, toolsInRequest: true });
      return { ok: true, messages, attached: config.attached };
    });

  it("is stored with the total after a reply, and replaced by the next reply", async () => {
    const h = makeHandle();
    turnWith(first);
    await makeReply(h.handle)("one", [], {});
    expect(h.session().usage).toEqual({ contextTokens: 500, buckets: first, scale: 1.8, toolsInRequest: true });
    turnWith(second);
    await makeReply(h.handle)("two", [], {});
    expect(h.session().usage).toEqual({ contextTokens: 500, buckets: second, scale: 1.8, toolsInRequest: true });
  });

  it("is cleared by a compaction, with the total", async () => {
    const earlier = [user("a"), assistant("b")];
    const h = makeHandle({ messages: earlier, usage: { contextTokens: 500, buckets: first, scale: 1.8, toolsInRequest: true } });
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      const messages = [...config.history, { ...user(config.text), compaction: true }, { ...assistant("S"), compaction: true }];
      cb.setMessages(messages);
      cb.setUsage({ contextTokens: 900, buckets: second, scale: 2, toolsInRequest: true });
      return { ok: true, messages, attached: config.attached };
    });
    await makeReply(h.handle)("summarize", earlier, { compact: true });
    expect(h.session().usage).toBeNull();
    expect(h.session().usage).toBeNull(); // the factor goes with the rest
  });

  it("survives a save and a load, and an old chat file has none and opens", async () => {
    const { withSessionDefaults } = await import("../../state/sessionDefaults");
    const saved = JSON.parse(JSON.stringify(makeHandle({ usage: { contextTokens: 500, buckets: first } }).session()));
    expect(withSessionDefaults(saved).usage).toEqual({ contextTokens: 500, buckets: first });
    const old = JSON.parse(JSON.stringify(makeHandle({ usage: { contextTokens: 500 } }).session()));
    const opened = withSessionDefaults(old);
    expect(opened.usage).toEqual({ contextTokens: 500 });
    expect(opened.usage).not.toHaveProperty("buckets");
    expect(opened.usage).not.toHaveProperty("scale");
    const older = withSessionDefaults(JSON.parse(JSON.stringify(makeHandle({ usage: { contextTokens: 500, buckets: first } }).session())));
    expect(older.usage).toEqual({ contextTokens: 500, buckets: first });
    expect(older.usage).not.toHaveProperty("scale");
  });
});

describe("makeReply for a compaction", () => {
  // The turn answers the way runTurn does when told to compact: its messages
  // carry `compaction`.
  function summaryTurn(summary: string, ok = true) {
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      cb.setError(null);
      cb.setFailed(null);
      const messages = [
        ...config.forgotten,
        ...config.history,
        { ...user(config.text), compaction: true },
        { ...assistant(summary), compaction: true },
      ];
      cb.setMessages(messages);
      cb.setUsage({ contextTokens: 900, promptTokens: 40 });
      return { ok, messages, attached: config.attached };
    });
  }
  const earlier = [user("a"), assistant("b"), user("c"), assistant("d")];

  it("tells the turn to compact, only when asked", async () => {
    const h = makeHandle({ messages: earlier });
    okTurn();
    await makeReply(h.handle)("hello", earlier, {});
    expect(mockRunTurn.mock.calls[0][0]).not.toHaveProperty("compact");
    summaryTurn("S");
    await makeReply(h.handle)("summarize", earlier, { compact: true });
    expect(mockRunTurn.mock.calls[1][0]).toMatchObject({ compact: true, text: "summarize" });
  });

  it("moves the history start to the request, and resets the token count and the fixed prompt", async () => {
    const h = makeHandle({ messages: earlier, promptDir: "/old", personaText: "old text" });
    summaryTurn("The summary.");
    const result = await makeReply(h.handle)("summarize", earlier, { compact: true });
    expect(result.ok).toBe(true);
    const s = h.session();
    expect(s.contextStart).toBe(earlier.length);
    expect(s.usage).toBeNull();
    expect(s.promptDir).toBeUndefined();
    expect(s.personaText).toBeUndefined();
    // Nothing was deleted.
    expect(s.messages).toHaveLength(earlier.length + 2);
    expect(s.messages.slice(0, earlier.length)).toEqual(earlier);
  });

  it("drops the signed thinking of the compaction turn's replies, and only theirs", async () => {
    const signed = [{ type: "thinking", thinking: "t", signature: "sig" }, { type: "text", text: "d" }] as any;
    const old = [user("a"), { ...assistant("b"), blocks: signed }];
    const h = makeHandle({ messages: old });
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      const messages = [
        ...config.forgotten,
        ...config.history,
        { ...user(config.text), compaction: true },
        { ...assistant("The summary."), compaction: true, blocks: signed },
      ];
      cb.setMessages(messages);
      return { ok: true, messages, attached: config.attached };
    });
    await makeReply(h.handle)("summarize", old, { compact: true });
    const s = h.session();
    // The reply written before the compaction keeps its blocks: it is no longer sent.
    expect(s.messages[1].blocks).toEqual(signed);
    expect(s.messages[3]).toMatchObject({ role: "assistant", content: "The summary.", compaction: true });
    expect(s.messages[3]).not.toHaveProperty("blocks");
  });

  it("leaves the history start and the token count alone when there is no summary", async () => {
    const h = makeHandle({ messages: earlier });
    summaryTurn("   ");
    await makeReply(h.handle)("summarize", earlier, { compact: true });
    expect(h.session().contextStart).toBe(0);
    expect(h.session().usage).toMatchObject({ contextTokens: 900 });
  });

  it("leaves them alone when the turn didn't finish", async () => {
    const h = makeHandle({ messages: earlier });
    summaryTurn("Half a summ", false);
    await makeReply(h.handle)("summarize", earlier, { compact: true });
    expect(h.session().contextStart).toBe(0);
  });

  it("sends the history from the history start, so a second compaction summarizes the first", async () => {
    const first = [...earlier, { ...user("summarize"), compaction: true }, { ...assistant("Summary one."), compaction: true }];
    const h = makeHandle({ messages: first, contextStart: earlier.length });
    summaryTurn("Summary two.");
    await makeReply(h.handle)("summarize", first, { compact: true });
    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    expect(config.history.map((m) => m.content)).toEqual(["summarize", "Summary one."]);
    expect(config.forgotten.map((m) => m.content)).toEqual(["a", "b", "c", "d"]);
    expect(h.session().contextStart).toBe(first.length);
  });
});

describe("makeReply for a reply that compacted inside itself", () => {
  // The turn answers the way runTurn does after compacting between two rounds
  // (agent.ts): the reply's opening, a round, the request and the summary
  // marked `compaction`, then the rest of the reply.
  const signed = [{ type: "thinking", thinking: "t", signature: "sig" }, { type: "text", text: "x" }] as any;
  function compactedTurn(planStep?: string, ok = true) {
    mockRunTurn.mockImplementation(async (config: RunTurnConfig, cb: RunTurnCallbacks) => {
      const own = planStep ? { planStep } : {};
      const messages = [
        ...config.forgotten,
        ...config.history,
        { ...user(config.text), ...own },
        { ...assistant("working"), ...own, blocks: signed },
        { ...user("summarize"), compaction: true, ...own },
        { ...assistant("The summary."), compaction: true, ...own, blocks: signed },
        { ...assistant("Done."), ...own, blocks: signed },
      ];
      cb.setMessages(messages);
      cb.setUsage({ contextTokens: 3000, promptTokens: 40 });
      return { ok, messages, attached: config.attached };
    });
  }
  const earlier = [user("a"), assistant("b")];

  it("a chat reply moves the history start to its summary's request, keeps its usage, and drops the signed thinking after it", async () => {
    for (const ok of [true, false]) {
      const h = makeHandle({ messages: earlier, promptDir: "/old", personaText: "old text" });
      compactedTurn(undefined, ok);
      await makeReply(h.handle)("Fix it", earlier, {});
      const s = h.session();
      expect(s.contextStart).toBe(earlier.length + 2);
      expect(s.usage).toMatchObject({ contextTokens: 3000 });
      expect(s.promptDir).toBeUndefined();
      expect(s.personaText).toBeUndefined();
      // Nothing was deleted; the work before the request keeps its blocks (no longer sent).
      expect(s.messages).toHaveLength(earlier.length + 5);
      expect(s.messages[earlier.length + 1].blocks).toEqual(signed);
      expect(s.messages[earlier.length + 3]).not.toHaveProperty("blocks");
      expect(s.messages[earlier.length + 4]).not.toHaveProperty("blocks");
    }
  });

  it("a plan step's own compaction never moves it", async () => {
    const h = makeHandle({ messages: earlier });
    compactedTurn("s1");
    await makeReply(h.handle)("Do step 1", earlier, { planStep: "s1" });
    expect(h.session().contextStart).toBe(0);
  });

  it("a compaction from before the reply doesn't move it either", async () => {
    const old = [...earlier, { ...user("summarize"), compaction: true }, { ...assistant("S"), compaction: true }, user("c")];
    const h = makeHandle({ messages: old, contextStart: 2 });
    okTurn();
    await makeReply(h.handle)("hello", old, {});
    expect(h.session().contextStart).toBe(2);
  });
});

// A plan step is not offered create_plan (a running plan never changes), and
// is not told how to use it; a main-chat reply still has both.
describe("which tools and prompt a reply sends", () => {
  const withStep = {
    ...env,
    toolContext: {
      ...env.toolContext,
      definitions: [{ function: { name: "create_plan" } }, { function: { name: "read_file" } }],
      systemPrompt: "main prompt",
      step: { definitions: [{ function: { name: "read_file" } }], systemPrompt: "step prompt" },
    },
  } as RunnerEnv;
  const sentBy = async (opts: { planStep?: string }, e: RunnerEnv = withStep) => {
    const h = makeHandle();
    h.handle.env = e;
    okTurn();
    await makeReply(h.handle)("Go", [], opts);
    const config = mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    return { names: (config.toolDefinitions as any[]).map((d) => d.function.name), prompt: config.systemPrompt };
  };

  it("a plan step's request has no create_plan and the step's prompt", async () => {
    expect(await sentBy({ planStep: "s1" })).toEqual({ names: ["read_file"], prompt: "step prompt" });
  });

  it("a main-chat request still has create_plan and the main prompt", async () => {
    expect(await sentBy({})).toEqual({ names: ["create_plan", "read_file"], prompt: "main prompt" });
  });

  it("a step with no step variant to use gets the main chat's", async () => {
    const plain = { ...withStep, toolContext: { ...withStep.toolContext, step: undefined } } as RunnerEnv;
    expect((await sentBy({ planStep: "s1" }, plain)).prompt).toBe("main prompt");
  });

  // An answer tool (the step verdict) is offered in the one step reply of its
  // kind only: not in the step's other replies, and never in the main chat.
  describe("answer tools", () => {
    const withAnswers = {
      ...withStep,
      toolContext: {
        ...withStep.toolContext,
        step: { ...withStep.toolContext.step!, answerDefinitions: { stepDispute: [{ function: { name: "report_step_verdict" } }] } },
      },
    } as RunnerEnv;

    it("the reply to a failed check gets the verdict tool after the step's tools", async () => {
      expect((await sentBy({ planStep: "s1", answers: "stepDispute" } as any, withAnswers)).names).toEqual(["read_file", "report_step_verdict"]);
    });

    it("a step's other replies don't", async () => {
      expect((await sentBy({ planStep: "s1" }, withAnswers)).names).toEqual(["read_file"]);
    });

    it("a main-chat reply never does, even if asked", async () => {
      expect((await sentBy({ answers: "stepDispute" } as any, withAnswers)).names).toEqual(["create_plan", "read_file"]);
    });

    it("a server that sends no answer tools leaves the list as it is", async () => {
      expect((await sentBy({ planStep: "s1", answers: "stepDispute" } as any)).names).toEqual(["read_file"]);
    });
  });

  // The step result tool is how a step says it finished or is blocked, so
  // every plan step reply gets it, whatever else it answers and whether the
  // step check is on or off (this list doesn't depend on it); a main-chat
  // reply never does. The check is not a reply
  // and gets only its own tool (checkAnswerDefinitions, runners.ts).
  describe("the step result tool", () => {
    const RESULT = { function: { name: "report_step_result" } };
    const withResult = {
      ...withStep,
      toolContext: {
        ...withStep.toolContext,
        step: {
          ...withStep.toolContext.step!,
          answerDefinitions: {
            stepResult: [RESULT],
            stepDispute: [{ function: { name: "report_step_verdict" } }],
            stepRecovery: [{ function: { name: "ask_step_question" } }],
            stepCheck: [{ function: { name: "report_step_check" } }],
          },
        },
      },
    } as RunnerEnv;

    it("every kind of plan step reply gets it, after the step's tools and before its own answer tool", async () => {
      for (const opts of [{ opensStep: true }, { retryNote: true }, {}]) {
        mockRunTurn.mockClear();
        expect((await sentBy({ planStep: "s1", ...opts } as any, withResult)).names).toEqual(["read_file", "report_step_result"]);
      }
      mockRunTurn.mockClear();
      expect((await sentBy({ planStep: "s1", answers: "stepDispute" } as any, withResult)).names).toEqual([
        "read_file",
        "report_step_result",
        "report_step_verdict",
      ]);
      mockRunTurn.mockClear();
      expect((await sentBy({ planStep: "s1", answers: "stepRecovery" } as any, withResult)).names).toEqual([
        "read_file",
        "report_step_result",
        "ask_step_question",
      ]);
    });

    it("is listed once even if a reply asks for it by name", async () => {
      expect((await sentBy({ planStep: "s1", answers: "stepResult" } as any, withResult)).names).toEqual(["read_file", "report_step_result"]);
    });

    it("a main-chat reply never gets it", async () => {
      expect((await sentBy({}, withResult)).names).toEqual(["create_plan", "read_file"]);
      mockRunTurn.mockClear();
      expect((await sentBy({ answers: "stepResult" } as any, withResult)).names).toEqual(["create_plan", "read_file"]);
    });

  });

  // The steps' answer tool goes to a chat reply for its create_plan call's
  // steps turn only, kept apart from the reply's own tools; a plan step never
  // gets it.
  describe("the steps' answer tool", () => {
    const PLAN_STEPS = [{ function: { name: "write_plan_steps" } }];
    const withPlanSteps = { ...withStep, toolContext: { ...withStep.toolContext, answerDefinitions: { planSteps: PLAN_STEPS } } } as RunnerEnv;
    const configFor = async (opts: { planStep?: string }) => {
      await sentBy(opts, withPlanSteps);
      return mockRunTurn.mock.calls[0][0] as RunTurnConfig;
    };

    it("a chat reply carries it for the steps turn, never in its own tools", async () => {
      const config = await configFor({});
      expect(config.planStepsDefinitions).toEqual(PLAN_STEPS);
      expect((config.toolDefinitions as any[]).map((d) => d.function.name)).toEqual(["create_plan", "read_file"]);
    });

    it("a plan step gets neither it nor create_plan", async () => {
      const config = await configFor({ planStep: "s1" });
      expect(config.planStepsDefinitions).toBeUndefined();
      expect((config.toolDefinitions as any[]).map((d) => d.function.name)).toEqual(["read_file"]);
    });
  });
});
