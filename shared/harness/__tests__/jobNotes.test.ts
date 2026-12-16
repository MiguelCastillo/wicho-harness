import { describe, expect, it } from "vitest";
import type { BackgroundJob } from "../../types/index";
import { JOB_COMMAND_MAX, JOB_WAKE_INTRO, JOBS_UPDATE_INTRO, isJobWakeEntry, jobReported, jobStatusText, jobsUpdate, jobWakeEntry, parseJobWakeEntry, withoutJobsUpdate } from "../jobNotes";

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

describe("withoutJobsUpdate", () => {
  it("leaves out the jobs block and nothing else", () => {
    const block = jobsUpdate([job("job-a")], []);
    expect(withoutJobsUpdate(`ctx\n\n${block}`)).toBe("ctx");
    expect(withoutJobsUpdate(block)).toBe("");
    expect(withoutJobsUpdate("ctx")).toBe("ctx");
    expect(withoutJobsUpdate("")).toBe("");
  });
});

describe("jobWakeEntry", () => {
  it("is the job's line as the chat update says it, with the when-done note under it", () => {
    const text = jobWakeEntry(job("job-a", { tail: "12 passed\ndone", whenDone: "rebuild the page" }));
    expect(text).toBe(
      [
        JOB_WAKE_INTRO,
        "- job-a ($ npm test): ended, exit code 0",
        "  Last lines:",
        "    12 passed",
        "    done",
        "",
        "When done: rebuild the page",
      ].join("\n"),
    );
  });

  it("holds no note line when the job carries none", () => {
    const text = jobWakeEntry(job("job-a"));
    expect(text).toBe([JOB_WAKE_INTRO, "- job-a ($ npm test): ended, exit code 0", "  No output to show."].join("\n"));
    expect(text).not.toContain("When done:");
  });
});

describe("parseJobWakeEntry", () => {
  it("reads a wake entry back: the job, how it ended and its note, without the output tail", () => {
    expect(parseJobWakeEntry(jobWakeEntry(job("job-a", { tail: "12 passed\ndone", whenDone: "rebuild the page" })))).toEqual({
      jobId: "job-a",
      command: "npm test",
      status: "ended, exit code 0",
      whenDone: "rebuild the page",
    });
  });

  it("has no note when the entry holds none, and reads a clipped command as it stands", () => {
    expect(parseJobWakeEntry(jobWakeEntry(job("job-a", { command: "make build", exitCode: null, signal: "SIGSEGV" })))?.whenDone).toBeNull();
    const long = jobWakeEntry(job("job-l", { command: `echo a\n${"x".repeat(JOB_COMMAND_MAX * 2)}` }));
    expect(parseJobWakeEntry(long)?.jobId).toBe("job-l");
  });

  it("is null for anything that is not a wake entry, or whose job line doesn't parse", () => {
    expect(parseJobWakeEntry("hello")).toBeNull();
    expect(parseJobWakeEntry(undefined as unknown as string)).toBeNull();
    expect(parseJobWakeEntry(`${JOB_WAKE_INTRO}\nnonsense`)).toBeNull();
    expect(isJobWakeEntry(jobWakeEntry(job("job-a")))).toBe(true);
    expect(isJobWakeEntry("hello")).toBe(false);
    expect(isJobWakeEntry(undefined)).toBe(false);
  });
});

describe("jobReported", () => {
  it("is true only when a message's update names the job", () => {
    const text = jobsUpdate([job("job-a")], []);
    expect(jobReported([], "job-a")).toBe(false);
    expect(jobReported([{ update: text }], "job-a")).toBe(true);
    expect(jobReported([{ update: "ctx" }], "job-a")).toBe(false);
    expect(jobReported([{ update: text }, { update: "ctx" }], "job-b")).toBe(false);
  });
});
