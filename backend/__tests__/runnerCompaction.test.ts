import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import type { ChatMessage } from "../../shared/types/index.ts";
import { COMPACT_FAILED, MAX_COMPACT_TRIES } from "../../shared/harness/index.ts";
import type { RunnerEnv, RunnerHandle } from "../../shared/harness/index.ts";
import { handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real the data folder. The session
// files themselves are held in memory (see memorySessions.ts).
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");
const reads = await import("../tools/reads.ts");
const { compactInstruction } = await import("../prompt/compactInstruction.ts");

// Compaction on the server (shared/harness/compact.ts): before a message when
// the chat's last request reached 92% of the window, or when the Compact
// session button asks, the model is asked for a summary as one more reply in
// the same run. Never after a reply: a reply that reaches the line compacts
// inside itself (agent.ts, tested in stepCompactionTurn.test.ts). The replies are fakes (what makeReply would do), so no
// model is needed. The model's window here is 1000 tokens.

const env = {
  connector: { id: "c", name: "C", url: "http://x", hasKey: true } as any,
  model: "m",
  models: [{ id: "m", contextSize: 1000 }] as any,
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: testHost, toolsOn: false,
  modelOptions: {},
} as RunnerEnv;

const hello: ChatMessage[] = [
  { role: "user", content: "Hi" },
  { role: "assistant", content: "Hello!" },
];

interface Call {
  text: string;
  compact: boolean;
  before: ChatMessage[];
}
let calls: Call[] = [];
// How full the chat is after a normal reply, in tokens of the 1000-token window.
let contextAfterReply = 100;
// What the model says when asked for the summary. "" is a failed attempt.
let summaryText = "The summary.";
// Called while the compaction reply runs, to let a test stop it.
let duringCompaction: (h: RunnerHandle) => void = () => {};

// What makeReply does, in short: streams the messages into the session, sets the
// usage, and for a compaction that got a summary moves the history start.
function fakeReply(h: RunnerHandle) {
  handles.set(h.sessionId, h);
  return async (text: string, before: ChatMessage[], opts: { compact?: boolean } = {}) => {
    const compact = opts.compact === true;
    calls.push({ text, compact, before });
    const flag = compact ? { compaction: true } : {};
    const messages: ChatMessage[] = [
      ...before,
      { role: "user", content: text, ...flag },
      { role: "assistant", content: compact ? summaryText : "Fine.", ...flag },
    ];
    h.edit((s) => ({ ...s, messages, usage: { contextTokens: compact ? 900 : contextAfterReply } as any }));
    if (compact) {
      duringCompaction(h);
      if (summaryText.trim()) {
        h.edit((s) => ({ ...s, contextStart: before.length, usage: null }));
      }
    }
    return { ok: true, messages };
  };
}

function save(id: string, messages: ChatMessage[] = hello, extra: object = {}) {
  putFile(id, { ...makeSession(id, 0), plan: null, messages, revision: 4, ...extra });
}

const startedAt = (id: string, text = "And now?", options: { compact?: boolean } = {}) =>
  runners.startTurn(id, env, { text, planning: false, ...options }, { reply: fakeReply, save: (s) => hub.save(s.id, s) });

async function turn(id: string, text = "And now?") {
  const run = await startedAt(id, text);
  await run.done;
}

// What the run tells pages when it ends: the events the hub publishes.
let events: any[] = [];
let unsubscribe: () => void = () => {};
const endErrors = () => events.filter((e) => e.type === "status" && e.data?.run === null).map((e) => e.data.error);

beforeEach(() => {
  resetFakes();
  events = [];
  unsubscribe = hub.subscribe((e) => events.push(e));
  calls = [];
  contextAfterReply = 100;
  summaryText = "The summary.";
  duringCompaction = () => {};
});

afterEach(async () => {
  unsubscribe();
  await runners.resetRunners();
  files.clear();
});

// The compaction line before a message: 92% of the window (COMPACT_SHARE).
const AT_LINE = 920;

describe("no compaction after a reply", () => {
  it("asks for no summary after a reply, however full it left the chat: a reply compacts inside itself", async () => {
    for (const after of [100, 600, AT_LINE, 990]) {
      save("a");
      calls = [];
      contextAfterReply = after;
      await turn("a");
      expect(calls.map((c) => c.compact)).toEqual([false]);
      expect(fileOf("a").contextStart).toBe(0);
      await runners.resetRunners();
    }
  });
});

describe("compaction before a message", () => {
  it("asks for a summary as one more reply when the last request reached 92%, and moves the history start to the request", async () => {
    save("a", hello, { usage: { contextTokens: AT_LINE } });
    await turn("a", "Next question");
    expect(calls.map((c) => c.compact)).toEqual([true, false]);
    expect(calls[0].text).toBe(await compactInstruction());
    const saved = fileOf("a");
    // Nothing was deleted: the request and the summary follow the chat, then the message.
    expect(saved.messages.slice(0, hello.length)).toEqual(hello);
    expect(saved.messages[hello.length]).toMatchObject({ role: "user", content: await compactInstruction(), compaction: true });
    expect(saved.messages[hello.length + 1]).toMatchObject({ role: "assistant", content: "The summary.", compaction: true });
    expect(saved.contextStart).toBe(hello.length);
    // The reply after it starts from the chat as the summary left it.
    expect(calls[1].before.at(-1)).toMatchObject({ role: "assistant", content: "The summary.", compaction: true });
    expect(saved.messages.at(-1)).toMatchObject({ role: "assistant", content: "Fine." });
    expect(saved.failed ?? null).toBeNull();
  });

  it("goes straight to the message under the line, 60% or 91.9% alike", async () => {
    for (const tokens of [600, AT_LINE - 1]) {
      save("a", hello, { usage: { contextTokens: tokens } });
      calls = [];
      await turn("a");
      expect(calls.map((c) => c.compact)).toEqual([false]);
      await runners.resetRunners();
    }
  });

  it("makes the model forget which files it has read, so it reads them again before a change", async () => {
    save("a", hello, { usage: { contextTokens: AT_LINE } });
    reads.markRead("a", "/f.txt", "text");
    expect(() => reads.requireRead("a", "/f.txt", "text")).not.toThrow();
    await turn("a");
    expect(() => reads.requireRead("a", "/f.txt", "text")).toThrow(/read \/f\.txt with read_file/);
  });

  it("puts the chat back as it was when there is no summary, and answers the message anyway", async () => {
    save("a", hello, { usage: { contextTokens: 1200 } });
    summaryText = "  ";
    await turn("a", "Next question");
    expect(calls.map((c) => c.compact)).toEqual([true, false]);
    const saved = fileOf("a");
    expect(saved.messages).toEqual([...hello, { role: "user", content: "Next question" }, { role: "assistant", content: "Fine." }]);
    expect(saved.contextStart).toBe(0);
    expect(saved.failed ?? null).toBeNull();
    expect(hub.liveRun("a")).toBeNull();
  });

  it("tries again before the next message, a limited number of times in a row", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    contextAfterReply = 950;
    summaryText = "";
    for (let i = 0; i < MAX_COMPACT_TRIES + 2; i++) await turn("a", `m${i}`);
    // A try before each message, until the tries are used up.
    expect(calls.filter((c) => c.compact)).toHaveLength(MAX_COMPACT_TRIES);
    expect(calls).toHaveLength(MAX_COMPACT_TRIES + 2 + MAX_COMPACT_TRIES);
  });

  it("counts from zero again once a reply leaves the chat under the line", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    contextAfterReply = 950;
    summaryText = "";
    for (let i = 0; i < MAX_COMPACT_TRIES; i++) await turn("a", `m${i}`);
    contextAfterReply = 100;
    await turn("a", "short");
    contextAfterReply = 950;
    await turn("a", "full again");
    calls = [];
    await turn("a", "again");
    expect(calls.map((c) => c.compact)).toEqual([true, false]);
  });

  it("does not count Stop during the summary as a failed try", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    duringCompaction = () => void runners.stopRun("a").catch(() => {});
    summaryText = "";
    for (let i = 0; i < MAX_COMPACT_TRIES + 1; i++) {
      calls = [];
      await turn("a", `m${i}`);
      expect(calls.some((c) => c.compact)).toBe(true);
    }
  });
});

describe("what the user is told", () => {
  it("nothing when it worked: the divider says so", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    await turn("a");
    expect(endErrors().every((e) => !e)).toBe(true);
  });

  it('"Session compaction failed." when there was no summary', async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    summaryText = "";
    await turn("a");
    expect(endErrors()).toEqual([COMPACT_FAILED]);
    expect(COMPACT_FAILED).toBe("Session compaction failed.");
  });

  it("the same for the button", async () => {
    save("a");
    summaryText = "";
    const run = await startedAt("a", "", { compact: true });
    await run.done;
    expect(endErrors()).toEqual([COMPACT_FAILED]);
  });

  it("nothing when the user stopped it", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    duringCompaction = () => void runners.stopRun("a").catch(() => {});
    summaryText = "";
    await turn("a");
    expect(endErrors().every((e) => !e)).toBe(true);
  });

  it("doesn't pause the queue: a message waiting for the reply still goes", async () => {
    const item = { id: "q1", text: "queued", options: { connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false }, queuedAt: 1 };
    save("a", hello, { queue: [item], usage: { contextTokens: 950 } });
    summaryText = "";
    const sent: string[] = [];
    const run = await runners.startTurn(
      "a",
      env,
      { text: "And now?", planning: false },
      { reply: fakeReply, save: (s) => hub.save(s.id, s), next: async (_id, queued) => void sent.push(queued.text) },
    );
    await run.done;
    expect(endErrors()).toEqual([COMPACT_FAILED]);
    expect(sent).toEqual(["queued"]);
    expect(fileOf("a").queuePaused).toBeFalsy();
  });
});

describe("the Compact session button", () => {
  it("asks for the summary only, whatever the chat's size, without a reply of its own", async () => {
    save("a", hello, { usage: { contextTokens: 100 } });
    const run = await startedAt("a", "", { compact: true });
    await run.done;
    expect(calls.map((c) => c.compact)).toEqual([true]);
    expect(fileOf("a").contextStart).toBe(hello.length);
  });

  it("still works after the automatic tries are used up", async () => {
    save("a", hello, { usage: { contextTokens: 950 } });
    contextAfterReply = 950;
    summaryText = "";
    for (let i = 0; i < MAX_COMPACT_TRIES; i++) await turn("a", `m${i}`);
    summaryText = "Now it works.";
    calls = [];
    const run = await startedAt("a", "", { compact: true });
    await run.done;
    expect(calls.map((c) => c.compact)).toEqual([true]);
    expect(fileOf("a").messages.at(-1)).toMatchObject({ content: "Now it works." });
  });

  it("is refused while a reply is running", async () => {
    save("a");
    duringCompaction = () => {};
    const slow = new Promise<void>((resolve) => setTimeout(resolve, 20));
    const first = runners.startTurn(
      "a",
      env,
      { text: "slow", planning: false },
      {
        reply: (h) => {
          handles.set(h.sessionId, h);
          return async (_t: string, before: ChatMessage[]) => {
            await slow;
            return { ok: true, messages: before };
          };
        },
        save: (s) => hub.save(s.id, s),
      },
    );
    const run = await first;
    await expect(startedAt("a", "", { compact: true })).rejects.toMatchObject({ status: 409 });
    await run.done;
  });
});
