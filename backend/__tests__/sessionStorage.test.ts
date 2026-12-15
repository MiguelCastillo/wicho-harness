import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { mkdir, readFile, readdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { beforeAll, describe, expect, it, vi } from "vitest";

// The modules read the home folder when they load, so it's pointed at a temp
// one first: these tests must never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { HttpError } = await import("../api/http.ts");
const { sessionRoutes } = await import("../sessions/sessions.ts");
const { convertWorkingDir } = await import("../sessions/sessionFile.ts");
const { createAndSave, ensureTestConnector, TEST_CONNECTOR } = await import("./createChat.ts");

const oldDir = () => path.join(dataDir(home.dir), "chats");
const sessionsDir = () => path.join(dataDir(home.dir), "sessions");
const sessionFile = (id: string) => path.join(sessionsDir(), id, "session.json");
const exists = (p: string) => stat(p).then(() => true, () => false);

const call = async (method: string, parts: string[], body?: unknown) => {
  const req = Readable.from(body === undefined ? [] : [Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  let text = "";
  const res = { statusCode: 200, setHeader() {}, end: (t: string) => void (text = t) } as unknown as ServerResponse;
  try {
    await sessionRoutes({ req, res, parts: ["sessions", ...parts], method, search: "" });
  } catch (e) {
    if (e instanceof HttpError) return { status: e.status, body: null };
    throw e;
  }
  return { status: res.statusCode, body: text ? JSON.parse(text) : null };
};

const saved = (id: string, extra: object = {}) => ({
  id,
  title: `Title ${id}`,
  updatedAt: 1,
  createdAt: 1,
  messages: [{ role: "user", content: "hi" }],
  ...extra,
});

// Old chat files exist before the first request, which is what moves them.
beforeAll(async () => {
  await mkdir(oldDir(), { recursive: true });
  await writeFile(path.join(oldDir(), "old-one.json"), JSON.stringify(saved("old-one", { updatedAt: 50 })));
  await writeFile(path.join(oldDir(), "wrong-name.json"), JSON.stringify(saved("another-id")));
  await writeFile(path.join(oldDir(), "broken.json"), "{ not json");
  await writeFile(path.join(oldDir(), "dup.json"), JSON.stringify(saved("dup", { title: "old copy" })));
  await mkdir(path.join(sessionsDir(), "dup"), { recursive: true });
  await writeFile(sessionFile("dup"), JSON.stringify(saved("dup", { title: "new copy", updatedAt: 60 })));
});

describe("moving old chat files into sessions", () => {
  it("lists a chat file from the old folder, now stored as sessions/<id>/session.json", async () => {
    const { body } = await call("GET", []);
    expect(body.map((s: any) => s.id)).toContain("old-one");
    expect(JSON.parse(await readFile(sessionFile("old-one"), "utf8")).title).toBe("Title old-one");
    expect(await exists(path.join(oldDir(), "old-one.json"))).toBe(false);
  });

  it("leaves a file whose id is not its name, a file that is not JSON, and a file whose session already exists", async () => {
    expect((await readdir(oldDir())).sort()).toEqual(["broken.json", "dup.json", "wrong-name.json"]);
    expect(JSON.parse(await readFile(sessionFile("dup"), "utf8")).title).toBe("new copy");
  });
});

describe("session routes", () => {
  it("saves a created chat with PUT in the session's folder and reads it back with GET", async () => {
    const put = await createAndSave("abc", saved("abc", { title: "Mine" }));
    expect(put.status).toBe(200);
    expect(JSON.parse(await readFile(sessionFile("abc"), "utf8")).title).toBe("Mine");
    expect((await call("GET", ["abc"])).body.messages).toEqual([{ role: "user", content: "hi" }]);
  });

  it("lists newest first and skips a folder that has no session.json", async () => {
    await mkdir(path.join(sessionsDir(), "only-worktrees", "worktrees"), { recursive: true });
    const ids = (await call("GET", [])).body.map((s: any) => s.id);
    expect(ids[0]).toBe("abc");
    expect(ids).not.toContain("only-worktrees");
  });

  it("stores a chat's connectorId, returns it, and keeps it through a rename", async () => {
    await ensureTestConnector("c-1");
    await createAndSave("conn-1", saved("conn-1", { model: "m", connectorId: "c-1" }));
    expect(JSON.parse(await readFile(sessionFile("conn-1"), "utf8")).connectorId).toBe("c-1");
    expect((await call("GET", ["conn-1"])).body.connectorId).toBe("c-1");
    await call("PATCH", ["conn-1"], { userName: "Renamed" });
    expect((await call("GET", ["conn-1"])).body.connectorId).toBe("c-1");
  });

  it("keeps the stored connectorId when a save sends one that is not text", async () => {
    await createAndSave("conn-keep", saved("conn-keep"));
    for (const value of [5, { id: "x" }]) {
      expect((await call("PUT", ["conn-keep"], saved("conn-keep", { connectorId: value }))).status).toBe(200);
      expect(JSON.parse(await readFile(sessionFile("conn-keep"), "utf8")).connectorId).toBe(TEST_CONNECTOR);
    }
  });

  it("saves a session with a draft and no messages, loads the draft back and lists it as a draft", async () => {
    const put = await createAndSave("draft-1", saved("draft-1", { messages: [], draft: "half a thought" }));
    expect(put.status).toBe(200);
    expect(put.body.draft).toBe("half a thought");
    expect(JSON.parse(await readFile(sessionFile("draft-1"), "utf8")).draft).toBe("half a thought");
    const got = (await call("GET", ["draft-1"])).body;
    expect(got).toMatchObject({ draft: "half a thought", messages: [] });
    const row = (await call("GET", [])).body.find((s: any) => s.id === "draft-1");
    expect(row.draft).toBe("half a thought");
  });

  it("lists a session without a draft, or with messages, as not a draft, and drops a blank or non-text draft", async () => {
    await createAndSave("draft-none", saved("draft-none", { messages: [] }));
    await createAndSave("draft-blank", saved("draft-blank", { messages: [], draft: "  \n" }));
    await createAndSave("draft-num", saved("draft-num", { messages: [], draft: 5 }));
    await createAndSave("draft-sent", saved("draft-sent", { draft: "already sent" }));
    const rows = (await call("GET", [])).body;
    for (const id of ["draft-none", "draft-blank", "draft-num", "draft-sent"]) expect(rows.find((s: any) => s.id === id).draft).toBeNull();
    expect("draft" in JSON.parse(await readFile(sessionFile("draft-blank"), "utf8"))).toBe(false);
    expect((await call("GET", ["draft-none"])).body.draft).toBeUndefined();
  });

  it("carries parentId in the list and in the PUT and PATCH answers, and null without one", async () => {
    const put = await createAndSave("child-1", saved("child-1", { parentId: "abc" }));
    expect(put.body.parentId).toBe("abc");
    const patch = await call("PATCH", ["child-1"], { title: "Renamed", userName: "Renamed" });
    expect(patch.body).toMatchObject({ id: "child-1", title: "Renamed", parentId: "abc" });
    const list = (await call("GET", [])).body;
    expect(list.find((s: any) => s.id === "child-1").parentId).toBe("abc");
    expect(list.find((s: any) => s.id === "abc").parentId).toBeNull();
    expect((await createAndSave("plain-1", saved("plain-1"))).body.parentId).toBeNull();
    expect((await call("PATCH", ["plain-1"], { userName: "X" })).body.parentId).toBeNull();
  });

  it("keeps a group set by PATCH through later saves, trims it, and clears it with null or empty", async () => {
    await createAndSave("grp-1", saved("grp-1"));
    expect((await call("PATCH", ["grp-1"], { group: "  Work  " })).body.group).toBe("Work");
    // A save from a page that never knew the group doesn't wipe it.
    expect((await call("PUT", ["grp-1"], saved("grp-1"))).body.group).toBe("Work");
    expect((await call("GET", [])).body.find((s: any) => s.id === "grp-1").group).toBe("Work");
    expect((await call("PATCH", ["grp-1"], { group: "" })).body.group).toBeNull();
    await call("PATCH", ["grp-1"], { group: "Work" });
    expect((await call("PATCH", ["grp-1"], { group: null })).body.group).toBeNull();
    expect((await createAndSave("grp-2", saved("grp-2"))).body.group).toBeNull();
  });

  it("refuses an id that is not a plain id", async () => {
    expect((await call("PUT", ["..%2Fx"], saved("x"))).status).toBe(400);
    expect((await call("GET", ["A_B"])).status).toBe(400);
  });

  it("deletes session.json and its empty folder", async () => {
    await createAndSave("gone", saved("gone"));
    expect((await call("DELETE", ["gone"])).status).toBe(200);
    expect(await exists(path.join(sessionsDir(), "gone"))).toBe(false);
  });

  it("deletes a session together with every session nested under it", async () => {
    await createAndSave("fam-p", saved("fam-p"));
    await createAndSave("fam-c", saved("fam-c", { parentId: "fam-p" }));
    await createAndSave("fam-g", saved("fam-g", { parentId: "fam-c" }));
    await createAndSave("fam-x", saved("fam-x"));
    const del = await call("DELETE", ["fam-p"]);
    expect(del.status).toBe(200);
    expect(del.body).toEqual({ id: "fam-p", deleted: ["fam-g", "fam-c", "fam-p"] });
    for (const id of ["fam-p", "fam-c", "fam-g"]) expect(await exists(sessionFile(id))).toBe(false);
    expect(await exists(sessionFile("fam-x"))).toBe(true);
  });

  it("deleting a nested session leaves its parent and its siblings", async () => {
    await createAndSave("one-p", saved("one-p"));
    await createAndSave("one-a", saved("one-a", { parentId: "one-p" }));
    await createAndSave("one-b", saved("one-b", { parentId: "one-p" }));
    expect((await call("DELETE", ["one-a"])).body).toEqual({ id: "one-a", deleted: ["one-a"] });
    expect(await exists(sessionFile("one-p"))).toBe(true);
    expect(await exists(sessionFile("one-b"))).toBe(true);
  });

  it("keeps the worktree of a nested session that is deleted with its parent", async () => {
    await createAndSave("wt-p", saved("wt-p"));
    await createAndSave("wt-c", saved("wt-c", { parentId: "wt-p" }));
    const work = path.join(sessionsDir(), "wt-c", "worktrees", "feature", "a.txt");
    await mkdir(path.dirname(work), { recursive: true });
    await writeFile(work, "work\n");
    await call("DELETE", ["wt-p"]);
    expect(await exists(sessionFile("wt-c"))).toBe(false);
    expect(await readFile(work, "utf8")).toBe("work\n");
  });

  it("deletes session.json but keeps a worktree in the folder", async () => {
    await createAndSave("keeps", saved("keeps"));
    const work = path.join(sessionsDir(), "keeps", "worktrees", "feature", "a.txt");
    await mkdir(path.dirname(work), { recursive: true });
    await writeFile(work, "work\n");
    await call("DELETE", ["keeps"]);
    expect(await exists(sessionFile("keeps"))).toBe(false);
    expect(await readFile(work, "utf8")).toBe("work\n");
  });
});

const attach = (p: string, kind: "file" | "folder") => ({ path: p, kind, source: "manual" });

describe("a session saved before chats had a working directory", () => {
  it("takes the first folder as workingDir, removes it from the attachments and keeps the others in order", () => {
    const old = {
      id: "s",
      attachments: [attach("/a/file.txt", "file"), attach("/work/app", "folder"), attach("/work/other", "folder")],
    };
    const before = JSON.stringify(old);
    const converted = convertWorkingDir(old);
    expect(converted.workingDir).toBe("/work/app");
    expect(converted.attachments).toEqual([attach("/a/file.txt", "file"), attach("/work/other", "folder")]);
    expect(converted.id).toBe("s");
    // The old object is left alone: the conversion builds a new one.
    expect(JSON.stringify(old)).toBe(before);
  });

  it("takes a folder that comes first in the list, and nothing else changes in the list", () => {
    const converted = convertWorkingDir({ attachments: [attach("/work/app", "folder"), attach("/a/file.txt", "file")] });
    expect(converted.workingDir).toBe("/work/app");
    expect(converted.attachments).toEqual([attach("/a/file.txt", "file")]);
  });

  it("gets null when only files are attached, and keeps them", () => {
    const files = [attach("/a/one.txt", "file"), attach("/a/two.txt", "file")];
    expect(convertWorkingDir({ attachments: files })).toEqual({ attachments: files, workingDir: null });
  });

  it("gets null when nothing is attached, or the attachments are missing", () => {
    expect(convertWorkingDir({ attachments: [] })).toEqual({ attachments: [], workingDir: null });
    expect(convertWorkingDir({ id: "s" })).toEqual({ id: "s", workingDir: null });
  });

  it("leaves a session that has workingDir alone, null included, even with a folder attached", () => {
    const withDir = { workingDir: "/work/app", attachments: [attach("/work/other", "folder")] };
    expect(convertWorkingDir(withDir)).toBe(withDir);
    const withNull = { workingDir: null, attachments: [attach("/work/other", "folder")] };
    expect(convertWorkingDir(withNull)).toBe(withNull);
    expect(withNull.attachments).toEqual([attach("/work/other", "folder")]);
  });

  const writeOld = async (id: string) => {
    await mkdir(path.join(sessionsDir(), id), { recursive: true });
    await writeFile(
      sessionFile(id),
      JSON.stringify(saved(id, { attachments: [attach("/a/file.txt", "file"), attach("/work/app", "folder")] })),
    );
  };

  it("is converted when read, and the file is not rewritten by reading", async () => {
    await writeOld("wd-read");
    const { body } = await call("GET", ["wd-read"]);
    expect(body.workingDir).toBe("/work/app");
    expect(body.attachments).toEqual([attach("/a/file.txt", "file")]);
    expect(JSON.parse(await readFile(sessionFile("wd-read"), "utf8")).workingDir).toBeUndefined();
  });

  it("is saved with the conversion by the next save", async () => {
    await writeOld("wd-put");
    const { body } = await call("GET", ["wd-put"]);
    expect((await call("PUT", ["wd-put"], body)).status).toBe(200);
    const onDisk = JSON.parse(await readFile(sessionFile("wd-put"), "utf8"));
    expect(onDisk.workingDir).toBe("/work/app");
    expect(onDisk.attachments).toEqual([attach("/a/file.txt", "file")]);
  });

  it("is saved with the conversion by a rename too, which edits the file it read", async () => {
    await writeOld("wd-patch");
    expect((await call("PATCH", ["wd-patch"], { userName: "Renamed" })).status).toBe(200);
    const onDisk = JSON.parse(await readFile(sessionFile("wd-patch"), "utf8"));
    expect(onDisk.workingDir).toBe("/work/app");
    expect(onDisk.attachments).toEqual([attach("/a/file.txt", "file")]);
  });

  it("keeps a working directory that was cleared: no folder comes back from the attachments", async () => {
    await createAndSave("wd-cleared", saved("wd-cleared", { workingDir: null, attachments: [attach("/work/other", "folder")] }));
    const { body } = await call("GET", ["wd-cleared"]);
    expect(body.workingDir).toBeNull();
    expect(body.attachments).toEqual([attach("/work/other", "folder")]);
  });
});

describe("replacing a chat's working directory", () => {
  const extra = [attach("/a/file.txt", "file"), attach("/docs", "folder")];

  it("leaves the attachments as they were, and the old folder is not kept as one", async () => {
    // A chat not started yet: a started chat's folder changes only by the user's explicit request.
    await createAndSave("wd-replace", saved("wd-replace", { messages: [], workingDir: "/work/old", attachments: extra }));
    const first = (await call("GET", ["wd-replace"])).body;
    expect(first.workingDir).toBe("/work/old");

    // The user's choice of another folder (a save never changes it).
    expect((await call("POST", ["wd-replace", "environment"], { item: "workingDir", value: "/work/new" })).status).toBe(200);
    const after = (await call("GET", ["wd-replace"])).body;
    expect(after.workingDir).toBe("/work/new");
    expect(after.attachments).toEqual(extra);
    expect(JSON.stringify(after)).not.toContain("/work/old");
    expect(JSON.stringify(JSON.parse(await readFile(sessionFile("wd-replace"), "utf8")))).not.toContain("/work/old");
  });

  it("clearing it leaves the attachments as they were too, and nothing takes its place", async () => {
    await createAndSave("wd-clear", saved("wd-clear", { messages: [], workingDir: "/work/old", attachments: extra }));
    const first = (await call("GET", ["wd-clear"])).body;
    expect(first.workingDir).toBe("/work/old");
    expect((await call("POST", ["wd-clear", "environment"], { item: "workingDir", value: null })).status).toBe(200);
    const after = (await call("GET", ["wd-clear"])).body;
    expect(after.workingDir).toBeNull();
    // The attached folder is not promoted to a working directory by reading.
    expect(after.attachments).toEqual(extra);
  });
});

describe("a session's queue of messages sent during a reply", () => {
  const item = (n: number, extra: object = {}) => ({
    id: `q${n}`,
    text: `message ${n}`,
    options: { connectorId: "c", model: "m", toolsOn: true, modelOptions: {}, planning: false },
    images: [{ id: "i1", mediaType: "image/png" }],
    queuedAt: 100 + n,
    ...extra,
  });
  // The server is the only writer of a queue, so a test puts one in the file.
  const withQueue = async (id: string, extra: object) => {
    await createAndSave(id, saved(id));
    const onDisk = JSON.parse(await readFile(sessionFile(id), "utf8"));
    await writeFile(sessionFile(id), JSON.stringify({ ...onDisk, ...extra }));
  };
  const onDisk = async (id: string) => JSON.parse(await readFile(sessionFile(id), "utf8"));

  it("is read back as saved, in order, with its pause", async () => {
    await withQueue("q-round", { queue: [item(1), item(2)], queuePaused: true });
    const { body } = await call("GET", ["q-round"]);
    expect(body.queue).toEqual([item(1), item(2)]);
    expect(body.queuePaused).toBe(true);
  });

  it("is left out of a session that never had one", async () => {
    await createAndSave("q-none", saved("q-none"));
    const { body } = await call("GET", ["q-none"]);
    expect("queue" in body).toBe(false);
    expect("queuePaused" in body).toBe(false);
    expect("queue" in (await onDisk("q-none"))).toBe(false);
  });

  it("is kept at 10 messages when a file holds more, and a bad item is dropped", async () => {
    await withQueue("q-cap", { queue: Array.from({ length: 13 }, (_, i) => item(i + 1)) });
    expect((await call("GET", ["q-cap"])).body.queue.map((q: any) => q.id)).toEqual(Array.from({ length: 10 }, (_, i) => `q${i + 1}`));
    await withQueue("q-bad", { queue: [item(1, { text: "  " }), item(2, { id: "" }), item(3)], queuePaused: "yes" });
    const { body } = await call("GET", ["q-bad"]);
    expect(body.queue.map((q: any) => q.id)).toEqual(["q3"]);
    expect(body.queuePaused).toBe(false);
  });

  it("is kept through a save from a page that never knew it, and a save can't change it", async () => {
    await withQueue("q-save", { queue: [item(1)], queuePaused: true });
    // A page that loaded the chat before anything was queued saves without it.
    expect((await call("PUT", ["q-save"], saved("q-save"))).status).toBe(200);
    expect(await onDisk("q-save")).toMatchObject({ queue: [item(1)], queuePaused: true });
    // A body with another queue, or a pause, is ignored.
    await call("PUT", ["q-save"], saved("q-save", { queue: [item(7), item(8)], queuePaused: false }));
    expect(await onDisk("q-save")).toMatchObject({ queue: [item(1)], queuePaused: true });
  });

  it("is kept through a rename", async () => {
    await withQueue("q-name", { queue: [item(1)] });
    await call("PATCH", ["q-name"], { userName: "Renamed" });
    expect((await call("GET", ["q-name"])).body.queue).toEqual([item(1)]);
  });

  it("a new session starts with none, whatever its first save says", async () => {
    await createAndSave("q-new", saved("q-new", { queue: [item(1)], queuePaused: true }));
    const file = await onDisk("q-new");
    expect("queue" in file).toBe(false);
    expect("queuePaused" in file).toBe(false);
  });
});

describe("the background jobs", () => {
  const job = (id: string, status: string) => ({ id, command: "npm test", cwd: "/repo", status, exitCode: null, signal: null, startedAt: 1, endedAt: null, owner: { serverId: "s", pid: 1 } });
  const onDisk = async (id: string) => JSON.parse(await readFile(sessionFile(id), "utf8"));

  it("are kept through a save from a page that never knew them, and a save can't change them", async () => {
    await createAndSave("j-save", saved("j-save"));
    await writeFile(sessionFile("j-save"), JSON.stringify({ ...(await onDisk("j-save")), jobs: [job("job-1", "done")] }));
    expect((await call("PUT", ["j-save"], saved("j-save"))).status).toBe(200);
    expect((await onDisk("j-save")).jobs).toEqual([job("job-1", "done")]);
    await call("PUT", ["j-save"], saved("j-save", { jobs: [job("job-9", "running")] }));
    expect((await onDisk("j-save")).jobs).toEqual([job("job-1", "done")]);
  });

  it("a session that never had any gets none from a save", async () => {
    await createAndSave("j-none", saved("j-none", { jobs: [job("job-1", "running")] }));
    expect("jobs" in (await onDisk("j-none"))).toBe(false);
  });
});

describe("the run record on GET", () => {
  it("shows a run that is live in this process, and hides a record a crash left in the file", async () => {
    const hub = await import("../sessions/runHub.ts");
    await createAndSave("with-run", saved("with-run"));
    const onDisk = JSON.parse(await readFile(sessionFile("with-run"), "utf8"));
    await writeFile(sessionFile("with-run"), JSON.stringify({ ...onDisk, run: { status: "running", startedAt: 5 } }));
    expect((await call("GET", ["with-run"])).body.run).toBeUndefined();

    await hub.beginRun("with-run");
    expect((await call("GET", ["with-run"])).body.run).toMatchObject({ status: "running" });
    await hub.endRun("with-run");
    expect((await call("GET", ["with-run"])).body.run).toBeUndefined();
  });

  const withRecord = async (id: string, run: object, extra: object = {}) => {
    await createAndSave(id, saved(id, extra));
    const onDisk = JSON.parse(await readFile(sessionFile(id), "utf8"));
    await writeFile(sessionFile(id), JSON.stringify({ ...onDisk, run }));
  };

  it("shows a run owned by another live process, and doesn't mark it cut off", async () => {
    const run = { status: "running", startedAt: 5, streaming: true, request: "reply", owner: { pid: 999999, port: 5175, checkedAt: Date.now() } };
    await withRecord("other-live", run, { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "par" }] });
    const before = await readFile(sessionFile("other-live"), "utf8");
    const { body } = await call("GET", ["other-live"]);
    expect(body.run).toMatchObject({ status: "running", owner: { port: 5175 } });
    expect(body.failed ?? null).toBeNull();
    expect(body.messages.some((m: any) => m.cutOff)).toBe(false);
    // Nothing was rewritten.
    expect(await readFile(sessionFile("other-live"), "utf8")).toBe(before);
  });

  it("settles a run whose owner is dead as interrupted, and saves it", async () => {
    const run = { status: "running", startedAt: 5, streaming: true, request: "reply", owner: { pid: 999999, port: 5175, checkedAt: Date.now() - 21_000 } };
    await withRecord("other-dead", run, { messages: [{ role: "user", content: "hi" }, { role: "assistant", content: "par" }] });
    const { body } = await call("GET", ["other-dead"]);
    expect(body.run).toBeUndefined();
    expect(body.failed).toBe("interrupted");
    expect(body.messages[1].cutOff).toBe(true);
    expect(JSON.parse(await readFile(sessionFile("other-dead"), "utf8")).run).toBeUndefined();
  });

  it("the list shows a live owner as running and a dead one as interrupted, without writing", async () => {
    const owner = (age: number) => ({ pid: 999999, port: 5175, checkedAt: Date.now() - age });
    await withRecord("list-live", { status: "running", startedAt: 5, owner: owner(1_000) });
    await withRecord("list-dead", { status: "running", startedAt: 5, owner: owner(21_000) });
    await createAndSave("list-none", saved("list-none"));
    const before = [await readFile(sessionFile("list-live"), "utf8"), await readFile(sessionFile("list-dead"), "utf8")];
    const rows = (await call("GET", [])).body;
    const status = (id: string) => rows.find((s: any) => s.id === id).runStatus;
    expect(status("list-live")).toBe("running");
    expect(status("list-dead")).toBe("interrupted");
    expect(status("list-none")).toBeNull();
    expect([await readFile(sessionFile("list-live"), "utf8"), await readFile(sessionFile("list-dead"), "utf8")]).toEqual(before);
  });
});
