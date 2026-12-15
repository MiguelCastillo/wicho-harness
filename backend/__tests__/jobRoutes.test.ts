import fs from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { BackgroundJob } from "../../shared/types/index.ts";
import { fakeShell, type FakeShell, type ShellCommandHandler } from "./support/fakeShell.ts";
import { files, fileOf, putFile } from "./memorySessions.ts";

// The shell is faked (fakeShell) and session files are held in memory;
// jobs.json and the jobs' output files are real, in a temp home folder.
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
const { jobRoutes } = await import("../api/jobRoutes.ts");
const { startJob } = await import("../work/jobs.ts");
const { jobRegistryFile, recordJobs } = await import("../work/jobRegistry.ts");
const { setProcessInfoReader, resetProcessInfoReader } = await import("../io/processInfo.ts");
const hub = await import("../sessions/runHub.ts");

const invoke = async (method: string, parts: string[]) => {
  const req = Object.assign(Readable.from([]), { method, headers: {} }) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, on() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    const handled = await jobRoutes({ req, res, parts, method, search: "" } as any);
    return { handled, status: res.statusCode, body: text ? JSON.parse(text) : {} };
  } catch (e: any) {
    return { handled: true, status: e.status as number, body: { error: e.message as string } };
  }
};

const osStartOf = (pid: number) => `Mon Jan 6 10:00:00 2025 #${pid}`;
const OTHER = "server-elsewhere";

// A running job another server, still alive (this test process), started and watches.
const othersJob = (sessionId: string, id: string, startedAt: number): BackgroundJob => ({
  id,
  command: `run ${id}`,
  cwd: "/repo",
  status: "running",
  exitCode: null,
  signal: null,
  startedAt,
  endedAt: null,
  owner: { serverId: OTHER, pid: process.pid },
  process: { pid: 4000 + startedAt, pgid: 4000 + startedAt, osStartTime: osStartOf(4000 + startedAt) },
  startedBy: { serverId: OTHER, pid: process.pid, port: 5173, hostname: "h", version: "1.0.0", commit: null, checkout: "/c" },
  origin: { sessionId },
});
const putChat = async (id: string, title: string, jobs: BackgroundJob[]) => {
  putFile(id, { id, title, messages: [], revision: 0, jobs });
  await recordJobs(id, jobs);
};

let shell: FakeShell | null = null;
const withShell = (...commands: ShellCommandHandler[]) => {
  shell = fakeShell([{ loginEnv: { ok: true, env: { PATH: "/from/profile" } } }, ...commands]);
  return shell;
};

beforeEach(() => {
  files.clear();
  fs.rmSync(jobRegistryFile(), { force: true });
  setProcessInfoReader(async (pid) => osStartOf(pid));
});
afterEach(() => {
  shell?.restore();
  shell = null;
  resetProcessInfoReader();
});

describe("GET /api/jobs", () => {
  it("lists every chat's jobs newest first, with the chat's title, and null for a deleted chat", async () => {
    withShell();
    await putChat("chat-a", "Build", [othersJob("chat-a", "job-1", 1), othersJob("chat-a", "job-3", 3)]);
    await putChat("chat-b", "Soak", [othersJob("chat-b", "job-2", 2)]);
    files.delete("chat-b");
    const { status, body } = await invoke("GET", ["jobs"]);
    expect(status).toBe(200);
    expect(body.jobs.map((j: any) => [j.id, j.sessionId, j.title, j.status, j.orphaned])).toEqual([
      ["job-3", "chat-a", "Build", "running", false],
      ["job-2", "chat-b", null, "running", false],
      ["job-1", "chat-a", "Build", "running", false],
    ]);
    expect(body.jobs[0]).toMatchObject({ owner: { serverId: OTHER }, startedBy: { port: 5173 }, origin: { sessionId: "chat-a" }, process: { pid: 4003 } });
  });

  it("leaves other paths and refuses other methods", async () => {
    expect((await invoke("GET", ["sessions"])).handled).toBe(false);
    expect((await invoke("POST", ["jobs"])).status).toBe(405);
  });
});

describe("POST /api/jobs/<session>/<job>/stop", () => {
  it("stops the job, answers with its end, and tells the list-wide stream", async () => {
    const fake = withShell({ command: "serve", untilKilled: true });
    putFile("chat-a", { id: "chat-a", title: "Build", messages: [], revision: 0 });
    const job = await startJob("chat-a", "serve", "/repo");
    const heard: string[] = [];
    const stop = hub.subscribe((e) => void (e.type === "jobList" && heard.push(e.id)));
    try {
      const { status, body } = await invoke("POST", ["jobs", "chat-a", job.id, "stop"]);
      expect(status).toBe(200);
      expect(body.job).toMatchObject({ id: job.id, sessionId: "chat-a", status: "stopped", signal: "SIGTERM" });
      expect(fake.started[0].signals).toEqual(["SIGTERM"]);
      expect(fileOf("chat-a").jobs[0].status).toBe("stopped");
      expect(heard).toContain("");
    } finally {
      stop();
    }
    const listed = (await invoke("GET", ["jobs"])).body.jobs;
    expect(listed).toMatchObject([{ id: job.id, status: "stopped", title: "Build" }]);
  });

  it("answers 404 for a job the chat doesn't have, or a deleted chat jobs.json doesn't list", async () => {
    withShell();
    await putChat("chat-a", "Build", [othersJob("chat-a", "job-1", 1)]);
    expect(await invoke("POST", ["jobs", "chat-a", "job-nope", "stop"])).toMatchObject({ status: 404, body: { error: "No such job" } });
    expect((await invoke("POST", ["jobs", "chat-gone", "job-1", "stop"])).status).toBe(404);
    expect((await invoke("POST", ["jobs", "Bad Id", "job-1", "stop"])).status).toBe(400);
    expect((await invoke("POST", ["jobs", "chat-a", "job-1"])).status).toBe(404);
    expect((await invoke("GET", ["jobs", "chat-a", "job-1", "stop"])).status).toBe(405);
  });

  it("answers 409 for a job another live server watches, and leaves it running", async () => {
    const fake = withShell();
    await putChat("chat-a", "Build", [othersJob("chat-a", "job-1", 1)]);
    const { status, body } = await invoke("POST", ["jobs", "chat-a", "job-1", "stop"]);
    expect(status).toBe(409);
    expect(body.error).toMatch(/runs on another wicho server/);
    expect(fake.adopted).toEqual([]);
    expect(fileOf("chat-a").jobs[0].status).toBe("running");
  });
});
