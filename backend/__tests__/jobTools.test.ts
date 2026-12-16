import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";
import { fakeShell, type FakeShell, type ShellCommandHandler } from "./support/fakeShell.ts";
import { fileOf, files, putFile } from "./memorySessions.ts";

// The shell is faked (fakeShell) and session files are held in memory; the
// folders a job runs in and its output file are real, in a temp home folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});
vi.mock("../sessions/sessionFile.ts", async (original) => (await import("./memorySessions.ts")).withMemory(await original<object>()));

process.env.SHELL = "/bin/test-shell";
const { JOB_TOOLS } = await import("../tools/jobTools.ts");
const { setJobSettings, DEFAULT_JOB_SETTINGS } = await import("../work/jobs.ts");
const { readJobRegistry } = await import("../work/jobRegistry.ts");
const { AccessNeeded, ApprovalNeeded, ToolError, effectOf } = await import("../tools/toolkit.ts");
import type { ToolContext, ToolSpec } from "../tools/toolkit.ts";

const ID = "chat-job-tools";
const OTHER = "chat-other";
const work = fs.realpathSync(fs.mkdtempSync(path.join(home.dir, "work-")));
const sub = path.join(work, "sub");
fs.mkdirSync(sub);
fs.writeFileSync(path.join(work, "a-file.txt"), "x");

const tool = (name: string): ToolSpec => JOB_TOOLS.find((t) => t.name === name)!;
const start = tool("start_job");
const read = tool("read_job");
const stop = tool("stop_job");

const ctx = (o: { chatId?: string; workingDir?: string | null; approved?: object | null; inStep?: boolean } = {}) =>
  ({
    chatId: o.chatId ?? ID,
    workingDir: o.workingDir === undefined ? work : o.workingDir,
    attachments: [],
    approved: o.approved ? JSON.stringify(o.approved) : null,
    ...(o.inStep === undefined ? {} : { inStep: o.inStep }),
  }) as unknown as ToolContext;

let shell: FakeShell | null = null;
const withShell = (...commands: ShellCommandHandler[]) => {
  shell = fakeShell([{ loginEnv: { ok: true, env: { PATH: "/from/profile" } } }, ...commands]);
  return shell;
};
// Lets a fake job that ends on the next tick end, and its end be written.
const settle = () => new Promise((r) => setTimeout(r, 5));

// Starts `command` the way the chat does: the call asks, then runs again with the approval it showed.
async function started(args: { command: string; cwd?: string; reason?: string; when_done?: string }, c = ctx()): Promise<string> {
  const asked = await start.run(c, args).catch((e) => e);
  expect(asked).toBeInstanceOf(ApprovalNeeded);
  const text = await start.run(
    ctx({ chatId: (c as any).chatId, workingDir: (c as any).workingDir, approved: asked.approval, inStep: (c as any).inStep }),
    args,
  );
  return /Started job (job-[\w-]+)/.exec(String(text))![1];
}

beforeEach(() => {
  files.clear();
  putFile(ID, { id: ID, title: "t", messages: [], revision: 0 });
  putFile(OTHER, { id: OTHER, title: "o", messages: [], revision: 0 });
});
afterEach(async () => {
  // Every job a test left running is stopped, so none outlives it.
  for (const id of [ID, OTHER]) {
    for (const j of (fileOf(id)?.jobs ?? []) as BackgroundJob[]) {
      if (j.status === "running") await stop.run(ctx({ chatId: id }), { id: j.id });
    }
  }
  shell?.restore();
  shell = null;
  setJobSettings(DEFAULT_JOB_SETTINGS);
});

describe("start_job", () => {
  it("tells the model when_done wakes a reply, and without it the job's end waits for the user's message", () => {
    const text = (start.definition as any).function.description as string;
    expect(text).toContain("pass when_done: when the job ends the server then starts a short reply in this chat by itself");
    expect(text).toContain("A job a plan step started never wakes the chat");
    expect(text).toContain("you only run again when the user sends a message, never when the job ends");
    expect(text).toContain("don't promise to do anything \"when it finishes\"");
    expect(text).toContain("say what it is and that you will do it on the user's next message");
    expect((read.definition as any).function.description).toContain("the chat update on the user's next message");
    const params = (start.definition as any).function.parameters.properties;
    expect(params.when_done.description).toContain("the server starts a short reply in this chat to do it");
  });

  it("asks for approval first, marked as a background command, and starts nothing before it", async () => {
    const fake = withShell({ command: "npm test", untilKilled: true });
    const err = await start.run(ctx(), { command: " npm test ", reason: "  Running the suite you asked for " }).catch((e) => e);
    expect(err).toBeInstanceOf(ApprovalNeeded);
    expect(err.approval).toEqual({ type: "command", command: "npm test", cwd: work, reason: "Running the suite you asked for", background: true });
    expect(fake.started).toHaveLength(0);
  });

  it("isn't run by run_command's approval of the same command", async () => {
    const fake = withShell({ command: "npm test", untilKilled: true });
    const runApproval = { type: "command", command: "npm test", cwd: work };
    await expect(start.run(ctx({ approved: runApproval }), { command: "npm test" })).rejects.toBeInstanceOf(ApprovalNeeded);
    expect(fake.started).toHaveLength(0);
  });

  it("once approved, starts the command and returns its id at once", async () => {
    const fake = withShell({ command: "npm test", untilKilled: true, output: "starting\n" });
    const id = await started({ command: "npm test" });
    expect(fake.started).toHaveLength(1);
    expect(fake.calls.find((c) => c.kind === "start")).toMatchObject({ command: "npm test", cwd: work });
    expect(fileOf(ID).jobs).toEqual([expect.objectContaining({ id, command: "npm test", cwd: work, status: "running" })]);
  });

  it("runs in the folder the model names, relative to the working directory", async () => {
    const fake = withShell({ command: "ls", untilKilled: true });
    await started({ command: "ls", cwd: "sub" });
    expect(fake.calls.find((c) => c.kind === "start")).toMatchObject({ cwd: sub });
  });

  it("refuses a missing command, a file as cwd, and no folder at all, before asking", async () => {
    withShell();
    await expect(start.run(ctx(), { command: "  " })).rejects.toThrow(ToolError);
    await expect(start.run(ctx(), { command: "ls", cwd: "a-file.txt" })).rejects.toThrow(/is a file; cwd must be a folder/);
    await expect(start.run(ctx({ workingDir: null }), { command: "ls" })).rejects.toThrow(/There's no working directory/);
  });

  it("asks for access to a folder outside the chat's", async () => {
    withShell();
    const outside = fs.realpathSync(fs.mkdtempSync(path.join(home.dir, "outside-")));
    await expect(start.run(ctx(), { command: "ls", cwd: outside })).rejects.toBeInstanceOf(AccessNeeded);
  });

  it("keeps a when-done note on the job, in the chat and in jobs.json, as one trimmed line", async () => {
    withShell({ command: "npm run build", untilKilled: true });
    const id = await started({ command: "npm run build", when_done: "  Rebuild the page,\n then remove the worktree. " });
    const note = "Rebuild the page, then remove the worktree.";
    expect(fileOf(ID).jobs).toEqual([expect.objectContaining({ id, whenDone: note })]);
    expect((await readJobRegistry()).find((e) => e.id === id)).toMatchObject({ sessionId: ID, whenDone: note });
  });

  it("leaves whenDone off a job started without one, or with a blank one", async () => {
    withShell({ command: /^ls/, untilKilled: true });
    await started({ command: "ls" });
    await started({ command: "ls -a", when_done: "   " });
    for (const j of fileOf(ID).jobs as BackgroundJob[]) expect(j).not.toHaveProperty("whenDone");
  });

  it("refuses a when-done note past the whenDoneChars setting, before asking or starting", async () => {
    setJobSettings({ whenDoneChars: 10 });
    const fake = withShell({ command: "ls", untilKilled: true });
    await expect(start.run(ctx(), { command: "ls", when_done: "x".repeat(11) })).rejects.toThrow(
      "when_done is 11 characters; keep it to 10 or fewer",
    );
    expect(fake.started).toHaveLength(0);
    expect(fileOf(ID).jobs ?? []).toEqual([]);
    await started({ command: "ls", when_done: "x".repeat(10) });
    expect(fileOf(ID).jobs[0].whenDone).toBe("x".repeat(10));
  });

  // A plan step isn't offered when_done (its jobs never wake the chat), so a
  // step's call that sends one anyway is refused and starts nothing.
  it("refuses when_done from a plan step, before asking or starting, approval or not", async () => {
    const fake = withShell({ command: "npm run dev", untilKilled: true });
    const args = { command: "npm run dev", when_done: "Stop the server." };
    for (const c of [ctx({ inStep: true }), ctx({ inStep: true, approved: { type: "command", command: "npm run dev", cwd: work, background: true } })]) {
      const err = await start.run(c, args).catch((e) => e);
      expect(err).toBeInstanceOf(ToolError);
      expect(err.message).toBe(
        "when_done isn't available in plan steps, and nothing was started. Call start_job again without it, " +
          "and do the follow-up work yourself in this step",
      );
    }
    expect(fake.started).toHaveLength(0);
    expect(fileOf(ID).jobs ?? []).toEqual([]);
  });

  it("starts a plan step's job without when_done, or with a blank one, as before", async () => {
    withShell({ command: /^npm run dev/, untilKilled: true });
    await started({ command: "npm run dev" }, ctx({ inStep: true }));
    await started({ command: "npm run dev -- --port 5160", when_done: "  " }, ctx({ inStep: true }));
    const jobs = fileOf(ID).jobs as BackgroundJob[];
    expect(jobs).toHaveLength(2);
    for (const j of jobs) expect(j).not.toHaveProperty("whenDone");
  });

  it("still takes when_done from a call that isn't a plan step's (inStep false or missing)", async () => {
    withShell({ command: /^ls/, untilKilled: true });
    await started({ command: "ls", when_done: "Rebuild." }, ctx({ inStep: false }));
    await started({ command: "ls -a", when_done: "Rebuild." });
    expect((fileOf(ID).jobs as BackgroundJob[]).map((j) => j.whenDone)).toEqual(["Rebuild.", "Rebuild."]);
  });

  it("names the cap in the argument's description", () => {
    const params = (start.definition as any).function.parameters;
    expect(params.required).toEqual(["command"]);
    expect(params.properties.when_done.description).toContain(`at most ${DEFAULT_JOB_SETTINGS.whenDoneChars} characters`);
  });

  it("refuses a start past the running-job limit, approval or not", async () => {
    setJobSettings({ maxRunning: 1 });
    const fake = withShell({ command: /^sleep/, untilKilled: true });
    await started({ command: "sleep 1" });
    const args = { command: "sleep 2" };
    const asked = await start.run(ctx(), args).catch((e) => e);
    await expect(start.run(ctx({ approved: asked.approval }), args)).rejects.toThrow(/already has 1 jobs running/);
    expect(fake.started).toHaveLength(1);
  });
});

describe("read_job", () => {
  it("returns the status and the output printed since the last read, asking nothing", async () => {
    const fake = withShell({ command: "replay", untilKilled: true, output: "one\n" });
    const id = await started({ command: "replay" });
    expect(await read.run(ctx(), { id })).toBe(`Job ${id} ($ replay): running\none`);
    expect(await read.run(ctx(), { id })).toBe(`Job ${id} ($ replay): running\n(no new output)`);
    fake.started[0].write("two\n");
    expect(await read.run(ctx(), { id })).toBe(`Job ${id} ($ replay): running\ntwo`);
  });

  it("says how a job ended and how much output is left for the next read", async () => {
    setJobSettings({ readBytes: 4 });
    withShell({ command: "big", fail: { code: 3, stdout: "abcdefghij" } });
    const id = await started({ command: "big" });
    await settle();
    expect(await read.run(ctx(), { id })).toBe(
      `Job ${id} ($ big): ended, exit code 3\nabcd\n[6 more bytes of output; call read_job again for them]`,
    );
  });

  it("shows the job's when-done note under its status", async () => {
    withShell({ command: "make", untilKilled: true, output: "built\n" });
    const id = await started({ command: "make", when_done: "Remove the worktree." });
    expect(await read.run(ctx(), { id })).toBe(`Job ${id} ($ make): running\nWhen done: Remove the worktree.\nbuilt`);
  });

  it("reads a job recorded before when-done notes, with no note line", async () => {
    withShell();
    const old = { id: "job-old", command: "make", cwd: work, status: "done", exitCode: 0, signal: null, startedAt: 1, endedAt: 2, owner: { serverId: "gone", pid: 1 } };
    putFile(ID, { id: ID, title: "t", messages: [], revision: 0, jobs: [old] });
    expect(await read.run(ctx(), { id: "job-old" })).toBe("Job job-old ($ make): ended, exit code 0\n(no new output)");
  });

  it("gives a clear error for an unknown id, naming the chat's jobs", async () => {
    withShell({ command: "ls", untilKilled: true });
    await expect(read.run(ctx(), { id: "job-nope" })).rejects.toThrow("This chat has no jobs");
    const id = await started({ command: "ls" });
    await expect(read.run(ctx(), { id: "job-nope" })).rejects.toThrow(`its jobs are ${id}`);
    await expect(read.run(ctx(), {})).rejects.toThrow(ToolError);
  });

  it("doesn't see another chat's jobs", async () => {
    withShell({ command: "ls", untilKilled: true });
    const id = await started({ command: "ls" }, ctx({ chatId: OTHER }));
    await expect(read.run(ctx(), { id })).rejects.toThrow("This chat has no jobs");
  });

  it("with wait, returns as soon as the job ends, with its status and output", async () => {
    const fake = withShell({ command: "suite", untilKilled: true, output: "one\n" });
    const id = await started({ command: "suite" });
    const begun = Date.now();
    const answer = read.run(ctx(), { id, wait: 60 });
    await settle();
    fake.started[0].write("two\n");
    fake.started[0].end({ code: 0, killedBy: null });
    expect(await answer).toBe(`Job ${id} ($ suite): ended, exit code 0\none\ntwo`);
    expect(Date.now() - begun).toBeLessThan(5_000);
  });

  it("with wait, says the job is still running once the wait is over", async () => {
    withShell({ command: "serve", untilKilled: true, output: "listening\n" });
    const id = await started({ command: "serve" });
    expect(await read.run(ctx(), { id, wait: 0.03 })).toBe(
      `Job ${id} ($ serve): running\n(Waited up to 0.03 seconds; it is still running.)\nlistening`,
    );
  });

  it("clamps the wait to the maxWaitSeconds setting, 300 by default", async () => {
    expect(DEFAULT_JOB_SETTINGS.maxWaitSeconds).toBe(300);
    const desc = (read.definition as any).function;
    expect(desc.description).toContain("pass wait instead");
    expect(desc.description).toContain("at most 300 seconds");
    expect(desc.parameters.properties.wait.description).toContain("at most 300; more counts as 300");
    expect(desc.parameters.required).toEqual(["id"]);
    setJobSettings({ maxWaitSeconds: 0.05 });
    withShell({ command: "serve", untilKilled: true });
    const id = await started({ command: "serve" });
    const begun = Date.now();
    expect(await read.run(ctx(), { id, wait: 1_000 })).toBe(
      `Job ${id} ($ serve): running\n(Waited up to 0.05 seconds; it is still running.)\n(no new output)`,
    );
    expect(Date.now() - begun).toBeLessThan(5_000);
  });

  it("without wait (or with none above zero) answers at once, exactly as before", async () => {
    withShell({ command: "serve", untilKilled: true, output: "hi\n" });
    const id = await started({ command: "serve" });
    expect(await read.run(ctx(), { id })).toBe(`Job ${id} ($ serve): running\nhi`);
    expect(await read.run(ctx(), { id, wait: 0 })).toBe(`Job ${id} ($ serve): running\n(no new output)`);
    expect(await read.run(ctx(), { id, wait: "soon" })).toBe(`Job ${id} ($ serve): running\n(no new output)`);
  });

  it("with wait, answers a job that already ended at once, with no wait line", async () => {
    withShell({ command: "make", output: "done\n" });
    const id = await started({ command: "make" });
    await settle();
    expect(await read.run(ctx(), { id, wait: 300 })).toBe(`Job ${id} ($ make): ended, exit code 0\ndone`);
  });

  it("with wait, stops waiting when the call is given up on", async () => {
    withShell({ command: "serve", untilKilled: true });
    const id = await started({ command: "serve" });
    const abort = new AbortController();
    const answer = read.run({ ...ctx(), signal: abort.signal } as ToolContext, { id, wait: 300 });
    await settle();
    abort.abort();
    expect(await answer).toContain(`Job ${id} ($ serve): running`);
  });

  it("reads the session's jobs from a call under a suffixed id", async () => {
    withShell({ command: "ls", untilKilled: true });
    const id = await started({ command: "ls" });
    expect(await read.run(ctx({ chatId: `${ID}:check` }), { id })).toContain(`Job ${id} ($ ls): running`);
  });
});

describe("stop_job", () => {
  it("stops a running job without asking and says how it ended", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    const id = await started({ command: "serve" });
    expect(await stop.run(ctx(), { id })).toBe(`Job ${id} ($ serve): stopped (SIGTERM)`);
    expect(fake.started[0].signals).toEqual(["SIGTERM"]);
    expect(fileOf(ID).jobs[0]).toMatchObject({ id, status: "stopped" });
  });

  it("answers a job that already ended as it is", async () => {
    const fake = withShell({ command: "make" });
    const id = await started({ command: "make" });
    await settle();
    expect(await stop.run(ctx(), { id })).toBe(`Job ${id} ($ make): ended, exit code 0`);
    expect(fake.started[0].signals).toEqual([]);
  });

  it("gives a clear error for an unknown id, and can't stop another chat's job", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    await expect(stop.run(ctx(), { id: "job-nope" })).rejects.toThrow("This chat has no jobs");
    const id = await started({ command: "serve" }, ctx({ chatId: OTHER }));
    await expect(stop.run(ctx(), { id })).rejects.toThrow("This chat has no jobs");
    expect(fake.started[0].signals).toEqual([]);
  });
});

describe("the job tools' facts", () => {
  it("say what each call changes", () => {
    expect(effectOf(start, {})).toBe("change");
    expect(effectOf(stop, {})).toBe("change");
    expect(effectOf(read, {})).toBe("none");
  });

  it("give the audit log the command and folder, or the job's id", () => {
    expect(start.audit!({ command: " npm test ", cwd: "sub", reason: "x" })).toEqual({ command: "npm test", cwd: "sub" });
    expect(read.audit!({ id: "job-1" })).toEqual({ job: "job-1" });
    expect(stop.audit!({ id: "job-1" })).toEqual({ job: "job-1" });
  });
});
