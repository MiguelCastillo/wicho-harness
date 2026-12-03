import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import type { ChatMessage, PlanStep } from "../../shared/types/index.ts";
import type { CommandDeps } from "../sessions/commands.ts";
import { handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// A Resend or Edit saves a shorter message list but the page's unchanged plan,
// plan position, past plans and thread notes. When a reply then starts, the
// server repairs the positions that pointed into the cut part (see
// repairPlanAnchors). Nothing is repaired by the save itself, so a send that
// fails leaves the plan as it was.

const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

const { commandRoutes } = await import("../sessions/commands.ts");
const { HttpError } = await import("../api/http.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");
const { startTurnFromOptions } = await import("../sessions/runStart.ts");

const env = { connector: null, model: "m", models: [], toolContext: { definitions: [], checkCommands: {} }, host: testHost, toolsOn: false, modelOptions: {} } as unknown as RunnerEnv;

// The reply starts and ends at once. `done` of the last turn started is kept.
let last: Awaited<ReturnType<typeof runners.startTurn>> | null = null;
const deps: CommandDeps = {
  start: async () => {},
  chat: async (id, text) => {
    last = await runners.startTurn(
      id,
      env,
      { text, planning: false },
      {
        save: (s) => hub.save(id, s),
        reply: (h) => {
          handles.set(h.sessionId, h);
          return async (t, before) => ({ ok: true, messages: [...before, { role: "user", content: t }, { role: "assistant", content: "ok" }] as ChatMessage[] });
        },
      },
    );
  },
};

async function send(id: string, text = "again") {
  const req = Readable.from([Buffer.from(JSON.stringify({ text, toolsOn: false, modelOptions: {} }))]) as unknown as IncomingMessage;
  const res = { statusCode: 200, setHeader() {}, end() {} } as unknown as ServerResponse;
  try {
    await commandRoutes({ req, res, parts: ["sessions", id, "commands", "message"], method: "POST", search: "" }, deps);
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, reason: e.extra?.reason as string | undefined };
    throw e;
  }
  await last?.done;
  return { status: res.statusCode, reason: undefined };
}

const step = (id: string, status: PlanStep["status"]): PlanStep => ({ id, text: id, status });
const turnWith = (callId: string): ChatMessage => ({ role: "assistant", content: "", toolCalls: [{ id: callId, name: "update_plan", arguments: "{}" }] } as ChatMessage);
const user = (content: string): ChatMessage => ({ role: "user", content }) as ChatMessage;

// The full chat before the cut: the plan at 00:05 was written in the turn with
// call "call-plan", which is the third message.
const full: ChatMessage[] = [user("one"), { role: "assistant", content: "two" } as ChatMessage, turnWith("call-plan"), user("four")];
// Resend: the failed reply is cut off, so the chat ends with the user's message.
const resendCut = full.slice(0, 1);
// Edit last: the last user message and everything after it is cut.
const editCut = full.slice(0, 1);
const planState = {
  plan: [step("a", "pending"), step("b", "pending")],
  planAnchor: "call-plan",
  planContext: "ctx",
  planSummary: "goal",
  planId: "p1",
  planProposal: { x: 1 },
};
const dropped = { plan: null, planAnchor: null, planContext: null, planSummary: null, planId: null, planProposal: null };

function saved(id: string, over: Record<string, unknown>) {
  putFile(id, { ...makeSession(id, 0), revision: 3, ...planState, ...over });
}
const keys = ["plan", "planAnchor", "planContext", "planSummary", "planId", "planProposal"] as const;
const planOf = (id: string) => Object.fromEntries(keys.map((k) => [k, fileOf(id)[k]]));

beforeEach(() => {
  resetFakes();
  last = null;
});
afterEach(async () => {
  await runners.resetRunners();
  files.clear();
});

describe("a reply that starts after the message list was cut", () => {
  for (const [name, cut] of [["Resend", resendCut], ["Edit last", editCut]] as const) {
    it(`${name}: drops a plan that never ran when its turn is gone`, async () => {
      saved("a", { messages: cut });
      expect(await send("a")).toEqual({ status: 200, reason: undefined });
      expect(planOf("a")).toEqual(dropped);
      // History is never cut by this: the reply's own messages follow the saved ones.
      expect(fileOf("a").messages.slice(0, cut.length)).toEqual(cut);
    });

    it(`${name}: keeps a plan that ran, past plans and thread notes, pinned below the last message`, async () => {
      saved("a", {
        messages: cut,
        plan: [step("a", "done"), step("b", "pending")],
        pastPlans: [{ steps: [step("o", "done")], anchor: "call-plan" }],
        threads: [{ sessionId: "t", summary: "x", anchor: "call-plan" }],
      });
      await send("a");
      const s = fileOf("a");
      expect(s.plan).toEqual([step("a", "done"), step("b", "pending")]);
      expect(s.planAnchor).toBe(`at:${cut.length}`);
      expect(s.planContext).toBe("ctx");
      expect(s.pastPlans[0].anchor).toBe(`at:${cut.length}`);
      expect(s.threads[0].anchor).toBe(`at:${cut.length}`);
    });
  }

  it("clamps an 'at:N' that is above the message count", async () => {
    saved("a", {
      messages: resendCut,
      plan: [step("a", "done")],
      planAnchor: "at:9",
      pastPlans: [{ steps: [step("o", "done")], anchor: "at:7" }],
      threads: [{ sessionId: "t", summary: "x", anchor: "at:5" }],
    });
    await send("a");
    const s = fileOf("a");
    expect([s.planAnchor, s.pastPlans[0].anchor, s.threads[0].anchor]).toEqual(["at:1", "at:1", "at:1"]);
  });

  it("leaves positions whose turn is still there alone", async () => {
    saved("a", {
      messages: full,
      planAnchor: "call-plan",
      pastPlans: [{ steps: [step("o", "done")], anchor: "at:2" }],
      threads: [{ sessionId: "t", summary: "x", anchor: "call-plan" }],
    });
    await send("a");
    const s = fileOf("a");
    expect(s.plan).toEqual(planState.plan);
    expect(s.planAnchor).toBe("call-plan");
    expect(s.pastPlans[0].anchor).toBe("at:2");
    expect(s.threads[0].anchor).toBe("call-plan");
  });

  it("leaves a session that another server is running untouched, and refuses the reply", async () => {
    const run = { status: "running", startedAt: Date.now(), owner: { pid: 99999, port: 5174, checkedAt: Date.now(), serverId: "another-server" } };
    saved("a", { messages: resendCut, run });
    const before = JSON.stringify(fileOf("a"));
    const r = await send("a");
    expect(r).toEqual({ status: 409, reason: "running elsewhere" });
    expect(JSON.stringify(fileOf("a"))).toBe(before);
  });

  it("leaves a session that this server is already running untouched", async () => {
    saved("a", { messages: full });
    // A first reply holds the session until it is released.
    let release: () => void = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    const first = await runners.startTurn(
      "a",
      env,
      { text: "first", planning: false },
      {
        save: (s) => hub.save("a", s),
        reply: (h) => {
          handles.set(h.sessionId, h);
          return async (_t, before) => {
            await gate;
            return { ok: true, messages: before };
          };
        },
      },
    );
    // The page now saves a shorter list (it can't while a run holds the session)
    // and a second reply is started: refused, and the stored plan stays.
    const before = JSON.stringify(fileOf("a"));
    await expect(runners.startTurn("a", env, { text: "second", planning: false }, {})).rejects.toMatchObject({ status: 409 });
    expect(JSON.stringify(fileOf("a"))).toBe(before);
    release();
    await first.done;
  });

  it("a send that fails before the reply starts leaves the plan alone", async () => {
    saved("a", { messages: resendCut });
    const before = JSON.stringify(fileOf("a"));
    // The starter's own refusal (the chat has no model): nothing was accepted.
    putFile("a", { ...fileOf("a"), model: "" });
    const withoutModel = JSON.stringify(fileOf("a"));
    const r = await send("a");
    expect(r).toEqual({ status: 409, reason: "no model" });
    expect(JSON.stringify(fileOf("a"))).toBe(withoutModel);
    expect(planOf("a")).toMatchObject({ plan: planState.plan, planAnchor: "call-plan" });
    // The real starter fails the same way, before it reads any server or touches the session.
    await expect(startTurnFromOptions("a", "x", { connectorId: "c", model: "m", toolsOn: false, modelOptions: {}, planning: false })).rejects.toMatchObject({
      status: 409,
      extra: { reason: "no model" },
    });
    expect(JSON.stringify(fileOf("a"))).toBe(withoutModel);
    expect(before).not.toBe(withoutModel);
  });

  it("a starter that throws leaves the plan alone", async () => {
    saved("a", { messages: resendCut });
    const before = JSON.stringify(fileOf("a"));
    const req = Readable.from([Buffer.from(JSON.stringify({ text: "x", toolsOn: false, modelOptions: {} }))]) as unknown as IncomingMessage;
    const res = { statusCode: 200, setHeader() {}, end() {} } as unknown as ServerResponse;
    await expect(
      commandRoutes({ req, res, parts: ["sessions", "a", "commands", "message"], method: "POST", search: "" }, { ...deps, chat: async () => { throw new HttpError(502, "unreachable"); } }),
    ).rejects.toMatchObject({ status: 502 });
    expect(JSON.stringify(fileOf("a"))).toBe(before);
  });
});
