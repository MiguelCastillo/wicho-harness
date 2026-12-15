import { describe, expect, it } from "vitest";
import type { BackgroundJob } from "../../types/index";
import { JOB_COMMAND_MAX, JOBS_UPDATE_INTRO, jobNoteView, jobStatusText, jobsUpdate, withoutJobsUpdate } from "../jobNotes";

const job = (id: string, o: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id,
  command: "npm test",
  cwd: "/repo",
  status: "done",
  exitCode: 0,
  signal: null,
  startedAt: 1,
  endedAt: 2,
  owner: { serverId: "s", pid: 1 },
  ...o,
});
const running = (id: string) => job(id, { status: "running", exitCode: null, endedAt: null });

describe("jobStatusText", () => {
  it("puts each status in plain words", () => {
    expect(jobStatusText(job("j", { status: "running" }))).toBe("running");
    expect(jobStatusText(job("j", { exitCode: 0 }))).toBe("ended, exit code 0");
    expect(jobStatusText(job("j", { exitCode: null, signal: "SIGSEGV" }))).toBe("ended, killed by SIGSEGV");
    expect(jobStatusText(job("j", { status: "stopped", exitCode: null, signal: "SIGKILL" }))).toBe("stopped (SIGKILL)");
    expect(jobStatusText(job("j", { status: "stopped", exitCode: null }))).toBe("stopped");
    expect(jobStatusText(job("j", { status: "lost", exitCode: null }))).toMatch(/^lost: /);
  });

  it("says a running job is orphaned and can still be stopped", () => {
    expect(jobStatusText(job("j", { status: "running" }), true)).toBe(
      "running, orphaned: no wicho server watches it, but stop_job can still stop it",
    );
    expect(jobStatusText(job("j", { exitCode: 0 }), true)).toBe("ended, exit code 0");
  });
});

describe("jobsUpdate", () => {
  it("is empty with no jobs, or only running ones", () => {
    expect(jobsUpdate(undefined, [])).toBe("");
    expect(jobsUpdate([], [])).toBe("");
    expect(jobsUpdate([running("job-a")], [])).toBe("");
  });

  it("gives one line per ended job, with how it ended and its last lines", () => {
    const text = jobsUpdate(
      [
        job("job-ok", { tail: "12 passed\ndone" }),
        running("job-run"),
        job("job-bad", { command: "make", exitCode: 3 }),
        job("job-gone", { status: "lost", exitCode: null }),
      ],
      [],
    );
    expect(text).toBe(
      [
        JOBS_UPDATE_INTRO,
        "- job-ok ($ npm test): ended, exit code 0",
        "  Last lines:",
        "    12 passed",
        "    done",
        "- job-bad ($ make): ended, exit code 3",
        "  No output to show.",
        `- job-gone ($ npm test): ${jobStatusText(job("x", { status: "lost" }))}`,
        "  No output to show.",
      ].join("\n"),
    );
    expect(text).toContain("read_job for more");
  });

  it("reports each ended job once: one already in an update of the history is left out", () => {
    const jobs = [job("job-a"), job("job-b")];
    const first = jobsUpdate(jobs, [{}]);
    expect(first).toContain("job-a");
    const history = [{ update: `ctx\n\n${first}` }];
    expect(jobsUpdate(jobs, history)).toBe("");
    const later = jobsUpdate([...jobs, job("job-c")], history);
    expect(later).toContain("job-c");
    expect(later).not.toContain("job-a");
  });

  it("clips a long command to one line", () => {
    const text = jobsUpdate([job("job-l", { command: `echo a\n${"x".repeat(JOB_COMMAND_MAX * 2)}` })], []);
    const line = text.split("\n")[1];
    expect(line).toContain("$ echo a x");
    expect(line).toContain("…): ended");
    expect(line.length).toBeLessThan(JOB_COMMAND_MAX + 50);
  });
});

describe("jobNoteView", () => {
  it("gives each way a job ends its look, heading and words, with how long it ran", () => {
    const at = { startedAt: 1_000, endedAt: 126_000 };
    expect(jobNoteView(job("j", at))).toEqual({ look: "done", heading: "Background job finished", ended: "Exit code 0", ranMs: 125_000 });
    expect(jobNoteView(job("j", { ...at, exitCode: 3 }))).toMatchObject({ look: "failed", heading: "Background job failed", ended: "Exit code 3" });
    expect(jobNoteView(job("j", { ...at, exitCode: null, signal: "SIGSEGV" }))).toMatchObject({ look: "failed", ended: "Killed by SIGSEGV" });
    expect(jobNoteView(job("j", { ...at, status: "stopped", exitCode: null, signal: "SIGTERM" }))).toMatchObject({
      look: "stopped",
      heading: "Background job stopped",
      ended: "Stopped with SIGTERM",
      ranMs: 125_000,
    });
    expect(jobNoteView(running("j"))).toMatchObject({ look: "running", ranMs: null });
  });

  it("doesn't say how long a lost job ran: its end is only when it was found lost", () => {
    expect(jobNoteView(job("j", { status: "lost", exitCode: null, startedAt: 1, endedAt: 99 }))).toMatchObject({
      look: "stopped",
      heading: "Background job lost",
      ranMs: null,
    });
  });
});

describe("withoutJobsUpdate", () => {
  it("leaves out the jobs block and nothing else", () => {
    const block = jobsUpdate([job("job-a")], []);
    expect(withoutJobsUpdate(`ctx\n\n${block}`)).toBe("ctx");
    expect(withoutJobsUpdate(block)).toBe("");
    expect(withoutJobsUpdate("ctx")).toBe("ctx");
    expect(withoutJobsUpdate("")).toBe("");
  });
});
