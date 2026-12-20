import type { IncomingMessage, ServerResponse } from "node:http";
import { testHost } from "../../shared/__tests__/testHost.ts";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerEnv } from "../../shared/harness/index.ts";
import type { CommandDeps } from "../sessions/commands.ts";
import { askOn, askedAnswer, fakeRun, handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
import { files, putFile } from "./memorySessions.ts";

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

const { commandRoutes } = await import("../sessions/commands.ts");
const { HttpError } = await import("../api/http.ts");
const hub = await import("../sessions/runHub.ts");
const runners = await import("../sessions/runners.ts");

// No model: a run starts from a fake, the way the real `run` command will start one from a real run.
const env = { connector: null, model: "m", models: [], toolContext: { definitions: [], checkCommands: {} }, host: testHost, toolsOn: false, modelOptions: {} } as unknown as RunnerEnv;
const deps: CommandDeps = {
  start: async (id: string) => {
    await runners.startRunner(id, env, {
      run: (cb) => fakeRun(id, cb),
      save: (s) => hub.save(id, s),
      reply: (h) => {
        handles.set(h.sessionId, h);
        return async (_text, before) => ({ ok: true, messages: before });
      },
    });
  },
};

// Answers the way the plugin does: an HttpError's extra fields sit next to `error`.
async function command(id: string, name: string, body: unknown = {}, method = "POST", withDeps: CommandDeps | null = deps) {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    const handled = await commandRoutes({ req, res, parts: ["sessions", id, "commands", name], method, search: "" }, withDeps ?? undefined);
    if (!handled) return { status: 0, body: null as any };
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: { ...e.extra, error: e.message } as any };
    throw e;
  }
  return { status: res.statusCode, body: text ? JSON.parse(text) : null } as { status: number; body: any };
}

const options = { connectorId: "c", model: "m", toolsOn: true, modelOptions: {} };
const cmd = (command: string, extra: object = {}) => ({ needsApproval: { type: "command", command, cwd: "/w", ...extra } }) as any;

beforeEach(() => resetFakes());
afterEach(async () => {
  await runners.resetRunners();
  files.clear();
});

// Runs one step that asks, with "approve all commands" on, and says how it went.
async function ran(ask: any) {
  putFile("a", { ...makeSession("a", 1), revision: 1, autoApprove: { commands: true } });
  askOn("a", "s1", ask);
  await command("a", "run", options);
  await vi.waitFor(() => expect(askedAnswer("a", "s1") !== undefined || hub.liveRun("a")?.ask !== undefined).toBe(true));
  const pending = hub.liveRun("a")?.ask;
  return { answer: askedAnswer("a", "s1"), pending: pending?.details as any };
}

// The shipped dangerous-command list is gone with the defaults: the server
// marks a command only when the project's own permissions rules say to ask
// (an ask rule's match — covered in permissionApprovals.test.ts). With
// "approve all commands" on, a command the project's rules don't cover is
// approved like any other; a mark that arrives from elsewhere (an older
// session, a hand-built approval) still only ever causes a question.
describe("commands with approve-all-commands on", () => {
  it("still auto-approves an ordinary command", async () => {
    const r = await ran(cmd("git status"));
    expect(r.answer).toBe(true);
    expect(r.pending).toBeUndefined();
  });

  it("approves a dangerous-looking command like any other: there are no built-in ask rules", async () => {
    const r = await ran(cmd("rm -rf build"));
    expect(r.answer).toBe(true);
    expect(r.pending).toBeUndefined();
  });

  it("approves a dangerous part inside a wrapped or compound command like any other", async () => {
    const r = await ran(cmd("ls && bash -c 'rm -rf build'"));
    expect(r.answer).toBe(true);
  });

  it("raises a question for a command that carries a dangerous mark, switches or not", async () => {
    // Nothing on the server marks a command except a matched ask rule (see
    // permissionApprovals.test.ts); a mark that arrives (an older session, a
    // hand-built approval) only ever causes a question, never an approval:
    // autoApproves skips a marked command (safe direction).
    const r = await ran(cmd("ls", { dangerous: [{ id: "x", label: "x", description: "x" }] }));
    expect(r.answer).toBeUndefined();
    expect(r.pending).toBeDefined();
  });
});