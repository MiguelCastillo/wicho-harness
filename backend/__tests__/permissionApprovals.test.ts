import { readdir, readFile, rm, mkdir, writeFile } from "node:fs/promises";
import { mkdtempSync, rmSync } from "node:fs";
import { testHost } from "../../shared/__tests__/testHost.ts";
import path from "node:path";
import { tmpdir } from "node:os";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { RunnerEnv, RunnerHandle } from "../../shared/harness/index.ts";
import { handles, makeSession, resetFakes } from "../../shared/__tests__/fakeRun.ts";
import { files, putFile } from "./memorySessions.ts";
import { PERMISSIONS_DIR_NAME, PERMISSIONS_FILE_NAME, PERMISSIONS_VERSION } from "../../shared/lib/permissions.ts";

// The ask path consults the project's permissions rules before any prompt
// (backend/sessions/runners.ts askUser): allow resolves silently with an
// audit line naming the matched rule, deny refuses and beats the session's
// auto-approve switches, and an ask rule's question carries the rule's own
// words (its mark on the approval); anything no rule covers goes on as
// before.
// Both shell doors (run_command, start_job) raise "command" approvals and
// file tools raise "change" ones, so all of them meet the one matcher here.
//
// The home folder is a temp one, so the real audit log is never touched, and
// each test works in a temp project folder of its own.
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
const { auditDir, resetSeenSessions } = await import("../platform/audit.ts");

const env = {
  connector: { id: "c", name: "C", url: "http://x", hasKey: true, apiKey: "sk-secret" } as any,
  model: "m",
  models: [],
  toolContext: { definitions: [], checkCommands: {} } as any,
  host: testHost,
  toolsOn: false,
  modelOptions: {},
} as RunnerEnv;

let during: (h: RunnerHandle) => Promise<void> = async () => {};
let release: (ok: boolean) => void = () => {};

function fakeReply(h: RunnerHandle) {
  handles.set(h.sessionId, h);
  return async () => {
    const controller = new AbortController();
    h.setAbort(controller);
    try {
      await during(h);
      const ok = await new Promise<boolean>((resolve) => {
        release = resolve;
        if (controller.signal.aborted) resolve(false);
        controller.signal.addEventListener("abort", () => resolve(false));
      });
      return { ok, messages: [] };
    } finally {
      h.setAbort(null);
    }
  };
}

const save = (id: string, extra: object = {}) => putFile(id, { ...makeSession(id, 0), plan: null, messages: [], revision: 1, ...extra });
const turn = (id: string) => runners.startTurn(id, env, { text: "Go", planning: false }, { reply: fakeReply, save: (s) => hub.save(s.id, s) });

const lines = async (event: string) => {
  const names = await readdir(auditDir()).catch(() => [] as string[]);
  const all = (await Promise.all(names.map((n) => readFile(path.join(auditDir(), n), "utf8")))).flatMap((t) =>
    t.trim().split("\n").filter(Boolean).map((l) => JSON.parse(l)),
  );
  return all.filter((l) => l.event === event);
};

// The chat's project folder: a temp one each test, with the rules file written
// into it when the test wants one.
let project: string;
const writeRules = async (file: object) => {
  await mkdir(path.join(project, PERMISSIONS_DIR_NAME), { recursive: true });
  await writeFile(path.join(project, PERMISSIONS_DIR_NAME, PERMISSIONS_FILE_NAME), JSON.stringify({ version: PERMISSIONS_VERSION, ...file }));
};

const cmd = (command: string, extra: object = {}) => ({ type: "command", command, cwd: project, ...extra });
const change = (p: string) => ({ type: "change", path: p, action: "edit", diff: "" });

// Waits until the run has a pending ask whose id is not `before` (or undefined
// when there is no ask yet at all).
const waitForAsk = async (before?: string) => {
  await vi.waitFor(() => {
    const ask = hub.liveRun("a")?.ask;
    if (before !== undefined) expect(ask?.id ?? "gone").not.toBe(before);
    expect(ask).toBeDefined();
  });
  return hub.liveRun("a")!.ask!;
};

beforeEach(async () => {
  await rm(auditDir(), { recursive: true, force: true });
  resetFakes();
  resetSeenSessions();
  during = async () => {};
  release = () => {};
  project = mkdtempSync(path.join(tmpdir(), "wicho-perm-project-"));
});
afterEach(async () => {
  await runners.resetRunners();
  rmSync(project, { recursive: true, force: true });
  files.clear();
});

describe("deny", () => {
  it("refuses a denied command with the rule's words, even with both session switches on", async () => {
    await writeRules({ shell: [{ pattern: "^git\\s+push\\b", effect: "deny", reason: "never push from this repo" }] });
    save("a", { workingDir: project, autoApprove: { commands: true, changes: true } });
    let caught: string | null = null;
    let answered: unknown = "none";
    during = async (h) => {
      try {
        answered = await h.askUser({ needsApproval: cmd("git push origin main") } as any, new AbortController().signal);
      } catch (e: any) {
        caught = e?.message ?? null;
      }
    };
    const started = await turn("a");
    await vi.waitFor(() => expect(caught).not.toBeNull());
    // The model is told why, and no question was raised for the user.
    expect(caught).toContain("never push from this repo");
    expect(answered).toBe("none");
    expect(hub.liveRun("a")?.ask).toBeUndefined();
    expect(await lines("ask.raised")).toHaveLength(0);
    const denied = await lines("ask.denied");
    expect(denied).toHaveLength(1);
    expect(denied[0]).toMatchObject({ session: "a", approval: "command", command: "git push origin main", ruleReason: "never push from this repo" });
    release(true);
    await started.done;
  });

  it("refuses a denied file change over the changes switch, inside the working directory", async () => {
    await writeRules({ files: [{ pattern: `${project}/**/.env`, effect: "deny", reason: "secrets stay out" }] });
    save("a", { workingDir: project, autoApprove: { changes: true } });
    let caught: string | null = null;
    during = async (h) => {
      try {
        await h.askUser({ needsApproval: change(path.join(project, ".env")) } as any, new AbortController().signal);
      } catch (e: any) {
        caught = e?.message ?? null;
      }
    };
    const started = await turn("a");
    await vi.waitFor(() => expect(caught).not.toBeNull());
    // The project's deny refuses it, and the session switch never sees a
    // denied action.
    expect(caught).toContain("secrets stay out");
    expect(hub.liveRun("a")?.ask).toBeUndefined();
    expect(await lines("ask.raised")).toHaveLength(0);
    expect((await lines("ask.denied"))[0]).toMatchObject({ approval: "change", path: path.join(project, ".env") });
    release(true);
    await started.done;
  });
});

describe("unknown falls through to ask", () => {
  it("asks for a command no rule covers, then for a file change no rule covers", async () => {
    // No rules file: nothing covers anything (there are no defaults). No
    // session switches either.
    save("a", { workingDir: project });
    during = async (h) => {
      const s = new AbortController().signal;
      await h.askUser({ needsApproval: cmd("git status") } as any, s);
      await h.askUser({ needsApproval: change(path.join(project, "a.ts")) } as any, s);
    };
    const started = await turn("a");
    const first = await waitForAsk();
    expect(first.details).toMatchObject({ type: "command", command: "git status" });
    await runners.answerAsk("a", first.id, false);
    const second = await waitForAsk(first.id);
    expect(second.details).toMatchObject({ type: "change", path: path.join(project, "a.ts") });
    await runners.answerAsk("a", second.id, false);
    release(false);
    await started.done;
  });

  it("asks for a worktree removal whatever the switches say", async () => {
    // A rule that would allow every command: it must not touch a worktree
    // removal, which has no rule space yet (unknown is never "none").
    await writeRules({ shell: [{ pattern: ".*", effect: "allow", reason: "everything, for this test" }] });
    save("a", { workingDir: project, autoApprove: { commands: true, changes: true } });
    during = async (h) => {
      await h.askUser({ needsApproval: { type: "worktree", action: "remove", repo: "/r", branch: "b", path: "/r" } } as any, new AbortController().signal);
    };
    const started = await turn("a");
    const ask = await waitForAsk();
    expect(ask.details).toMatchObject({ type: "worktree" });
    await runners.answerAsk("a", ask.id, false);
    release(false);
    await started.done;
  });
});

describe("an ask rule prompts with the rule's words", () => {
  it("carries the matched rule into the question, over the approve-all switch", async () => {
    await writeRules({ shell: [{ pattern: "^rm\\b", effect: "ask", reason: "deletes ask in this project", label: "Deletes" }] });
    save("a", { workingDir: project, autoApprove: { commands: true } });
    during = async (h) => {
      await h.askUser({ needsApproval: cmd("rm -rf build") } as any, new AbortController().signal);
    };
    const started = await turn("a");
    const ask = await waitForAsk();
    // The session's switch never waves through an action a rule says to ask
    // about, and the question carries the rule's own words: the page's note
    // ("Always asks: ...") and the one-time-only answer read them, and no
    // hardcoded list is involved.
    expect(ask.kind).toBe("approval");
    expect(ask.details).toMatchObject({
      type: "command",
      command: "rm -rf build",
      dangerous: [{ id: "^rm\\b", label: "Deletes", description: "deletes ask in this project" }],
    });
    await runners.answerAsk("a", ask.id, false);
    release(false);
    await started.done;
  });

  it("falls back to the rule's reason when it has no label", async () => {
    await writeRules({ shell: [{ pattern: "^rm\\b", effect: "ask", reason: "deletes ask in this project" }] });
    save("a", { workingDir: project, autoApprove: { commands: true } });
    during = async (h) => {
      await h.askUser({ needsApproval: cmd("rm -rf build") } as any, new AbortController().signal);
    };
    const started = await turn("a");
    const ask = await waitForAsk();
    expect(ask.details).toMatchObject({
      dangerous: [{ label: "Permissions rule", description: "deletes ask in this project" }],
    });
    await runners.answerAsk("a", ask.id, false);
    release(false);
    await started.done;
  });

  it("leaves a command no ask rule matches unmarked, and keeps a mark that arrives", async () => {
    await writeRules({ shell: [{ pattern: "^rm\\b", effect: "ask", reason: "deletes" }] });
    save("a", { workingDir: project });
    during = async (h) => {
      const s = new AbortController().signal;
      // Uncovered: the question goes on as before, with no mark of its own.
      await h.askUser({ needsApproval: cmd("git status") } as any, s);
      // A mark that arrives (an older session, a hand-built approval) is kept.
      await h.askUser({ needsApproval: cmd("ls", { dangerous: [{ id: "kept", label: "kept", description: "kept" }] }) } as any, s);
    };
    const started = await turn("a");
    const first = await waitForAsk();
    expect(first.details).toMatchObject({ type: "command", command: "git status" });
    expect((first.details as any).dangerous).toBeUndefined();
    await runners.answerAsk("a", first.id, false);
    const second = await waitForAsk(first.id);
    expect((second.details as any).dangerous).toEqual([{ id: "kept", label: "kept", description: "kept" }]);
    await runners.answerAsk("a", second.id, false);
    release(false);
    await started.done;
  });
});

describe("allow resolves without a question", () => {
  it("audits an allowed command with the matched rule and never asks", async () => {
    await writeRules({ shell: [{ pattern: "^npm\\b", effect: "allow", reason: "npm is this project's runner" }] });
    save("a", { workingDir: project });
    let answers: unknown[] = [];
    during = async (h) => {
      const s = new AbortController().signal;
      // run_command and start_job alike: the same space, the same matcher.
      answers = [await h.askUser({ needsApproval: cmd("npm test") } as any, s), await h.askUser({ needsApproval: cmd("npm run watch", { background: true }) } as any, s)];
    };
    const started = await turn("a");
    await vi.waitFor(() => expect(answers).toEqual([true, true]));
    expect(hub.liveRun("a")?.ask).toBeUndefined();
    expect(await lines("ask.raised")).toHaveLength(0);
    const auto = await lines("ask.auto");
    expect(auto).toHaveLength(2);
    expect(auto[0]).toMatchObject({
      session: "a",
      approved: true,
      approvedBy: "permissions-rule",
      approval: "command",
      command: "npm test",
      rule: "^npm\\b",
      ruleReason: "npm is this project's runner",
    });
    expect(auto[1]).toMatchObject({ command: "npm run watch" });
    release(true);
    await started.done;
  });

  it("allows a change the project file allows, audited without a prompt", async () => {
    await writeRules({ files: [{ pattern: `${project}/**`, effect: "allow", reason: "Inside this project." }] });
    save("a", { workingDir: project });
    let answer: unknown = "none";
    during = async (h) => {
      answer = await h.askUser({ needsApproval: change(path.join(project, "src/a.ts")) } as any, new AbortController().signal);
    };
    const started = await turn("a");
    await vi.waitFor(() => expect(answer).toBe(true));
    expect(await lines("ask.raised")).toHaveLength(0);
    const auto = await lines("ask.auto");
    expect(auto).toHaveLength(1);
    expect(auto[0]).toMatchObject({ session: "a", approved: true, approvedBy: "permissions-rule", approval: "change", path: path.join(project, "src/a.ts"), ruleReason: "Inside this project." });
    release(true);
    await started.done;
  });
});