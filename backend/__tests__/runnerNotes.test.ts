import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import type { RunTurnCallbacks, RunTurnConfig } from "../../shared/harness/index.ts";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import type { ChatMessage } from "../../shared/types/index.ts";
import { fakeRun, finish, handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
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
const { startAside } = await import("../sessions/aside.ts");

// A message sent while a plan runs is answered beside it as an ordinary chat
// message and reply (backend/sessions/aside.ts): it goes into the chat with no
// marking, and no step sees it — steps start fresh, and nothing is folded into
// a step's prompt any more. The run is a fake that walks the plan the way
// runPlan does (see fakeRun.ts); no model.

const SECRET = "sk-secret-key";
const env = {
  connector: { id: "c", name: "C", url: "http://x", hasKey: true, apiKey: SECRET } as any,
  model: "m",
  models: [],
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: testHost, toolsOn: false,
  modelOptions: {},
} as RunnerEnv;

async function start(id: string, steps = 3) {
  putFile(id, { ...makeSession(id, steps), revision: 1 });
  return runners.startRunner(id, env, {
    run: (cb) => fakeRun(id, cb),
    save: (s) => hub.save(s.id, s),
    reply: (h) => {
      handles.set(h.sessionId, h);
      return async (_text, before) => ({ ok: true, messages: before });
    },
  });
}

async function flush() {
  for (let i = 0; i < 6; i++) await vi.advanceTimersByTimeAsync(0);
}

const live = (id: string) => handles.get(id)!.getSession();

let events: any[] = [];
let unsubscribe = () => {};

let configs: RunTurnConfig[] = [];
let finishReply: () => void = () => {};

// What runTurn does for the parts these tests look at: it writes the message
// and the answer through setMessages (each marked, the way runTurn marks them,
// so the reply's own messages can be told apart from the history), then waits
// for the test.
async function fakeTurn(config: RunTurnConfig, cb: RunTurnCallbacks) {
  configs.push(config);
  const message: ChatMessage = { role: "user", content: config.text, aside: true };
  cb.setMessages([...config.history, message, { role: "assistant", content: "On it.", aside: true }]);
  await new Promise<void>((resolve) => {
    finishReply = resolve;
    config.controller.signal.addEventListener("abort", () => resolve());
  });
  if (config.controller.signal.aborted) return { ok: false, messages: [], attached: [] };
  cb.setMessages([...config.history, message, { role: "assistant", content: "Done.", aside: true }]);
  return { ok: true, messages: [], attached: [] };
}

beforeEach(() => {
  vi.useFakeTimers();
  resetFakes();
  events = [];
  configs = [];
  finishReply = () => {};
  unsubscribe = hub.subscribe((e) => events.push(e));
});

afterEach(async () => {
  unsubscribe();
  await runners.resetRunners();
  files.clear();
  vi.useRealTimers();
});

describe("a message answered beside a running plan", () => {
  it("is an ordinary message in the chat, and no step sees it", async () => {
    await start("a", 3);
    await flush(); // step 1 is in flight

    const { done } = await startAside("a", env, "  Use tabs, not spaces  ", { turn: fakeTurn });
    // The message and the answer are in the chat at once, with no marking.
    expect(live("a").messages).toEqual([
      { role: "user", content: "Use tabs, not spaces" },
      { role: "assistant", content: "On it." },
    ]);
    // The plan keeps running meanwhile: still running, not waiting for it.
    expect(hub.liveRun("a")).toMatchObject({ status: "running" });

    finishReply();
    await done;
    finish("a", "s1");
    await flush();
    finish("a", "s2");
    await flush();
    finish("a", "s3");
    await flush();

    // The saved chat has them, ordinary, in place; nothing is marked as aside.
    const saved = fileOf("a");
    expect(saved.messages).toEqual([
      { role: "user", content: "Use tabs, not spaces" },
      { role: "assistant", content: "Done." },
    ]);
    expect(saved.run).toBeUndefined();
  });

  it("folds nothing into a step and acknowledges nothing: no notes in the record, no ack events", async () => {
    await start("a", 3);
    await flush();
    const { done } = await startAside("a", env, "Use tabs", { turn: fakeTurn });
    // The run record carries no waiting notes any more.
    expect("notes" in (hub.liveRun("a") ?? {})).toBe(false);
    finishReply();
    await done;
    finish("a", "s1");
    await flush();
    finish("a", "s2");
    await flush();
    finish("a", "s3");
    await flush();
    expect(events.some((e) => e.type === "ack")).toBe(false);
    expect(hub.liveRun("a")).toBeNull();
  });

  it("puts nothing secret in the events or the saved session", async () => {
    await start("a", 3);
    await flush();
    const { done } = await startAside("a", env, "plain words", { turn: fakeTurn });
    finishReply();
    await done;
    finish("a", "s1");
    await flush();
    finish("a", "s2");
    await flush();
    finish("a", "s3");
    await flush();
    expect(JSON.stringify(events)).not.toContain(SECRET);
    expect(JSON.stringify(fileOf("a"))).not.toContain(SECRET);
  });
});

describe("closing the server", () => {
  it("stopAllRuns ends every run properly, with its last save", async () => {
    await start("a", 2);
    await start("b", 2);
    await flush();
    expect(hub.liveRuns().map((r) => r.id).sort()).toEqual(["a", "b"]);
    // The forced form: every run is cut and ended (the clean drain uses the
    // default, which leaves runs with a request in flight alone).
    await runners.stopAllRuns({ force: true });
    expect(hub.liveRuns()).toEqual([]);
    // The step that was in flight is back to pending, noted as stopped, and saved that way.
    expect(fileOf("a").plan[0]).toMatchObject({ status: "pending", note: "Paused" });
    expect(fileOf("a").run).toBeUndefined();
    expect(fileOf("b").plan[0]).toMatchObject({ status: "pending", note: "Paused" });
  });
});
