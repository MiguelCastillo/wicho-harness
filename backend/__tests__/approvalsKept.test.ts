import type { IncomingMessage, ServerResponse } from "node:http";
import { dataDir } from "../platform/dataDir.ts";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { Readable } from "node:stream";
import { describe, expect, it, vi } from "vitest";

// Home folder pointed at a temp one: these tests never touch the real the data folder.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const { sessionRoutes } = await import("../sessions/sessions.ts");
const { settleSession } = await import("../platform/restart.ts");
const { writeSession } = await import("../sessions/sessionFile.ts");
const { createAndSave } = await import("./createChat.ts");

const onDisk = async (id: string) =>
  JSON.parse(await readFile(path.join(dataDir(home.dir), "sessions", id, "session.json"), "utf8"));

const put = async (id: string, body: unknown) => {
  const req = Readable.from([Buffer.from(JSON.stringify(body))]) as unknown as IncomingMessage;
  const res = { statusCode: 200, setHeader() {}, end() {} } as unknown as ServerResponse;
  await sessionRoutes({ req, res, parts: ["sessions", id], method: "PUT", search: "" });
  return res.statusCode;
};

// The session-wide auto-approve feature is gone. Old session.json files may
// still carry the `autoApprove` field: it is unknown data now. It never grants
// anything (the ask path no longer reads it — see askAudit.test.ts) and never
// crashes a read, a save or a settle; a save that doesn't send it drops it.
const legacy = { changes: true, commands: true };
const started = [{ role: "user", content: "hi" }];

describe("the saved autoApprove field is ignored as unknown data", () => {
  it("a chat carrying it reads fine, and a save without it drops it", async () => {
    await createAndSave("ap-legacy", { messages: [] });
    const file = await onDisk("ap-legacy");
    await writeSession("ap-legacy", { ...file, autoApprove: legacy });
    expect((await onDisk("ap-legacy")).autoApprove).toEqual(legacy);
    const req = Readable.from([]) as unknown as IncomingMessage;
    const res = { statusCode: 200, setHeader() {}, end() {} } as unknown as ServerResponse;
    await sessionRoutes({ req, res, parts: ["sessions", "ap-legacy"], method: "GET", search: "" });
    expect(res.statusCode).toBe(200);
    expect(await put("ap-legacy", { id: "ap-legacy", messages: [] })).toBe(200);
    expect(await onDisk("ap-legacy")).not.toHaveProperty("autoApprove");
  });

  it("a save that still sends it does not crash and grants nothing", async () => {
    await createAndSave("ap-stale", { messages: [] });
    expect(await put("ap-stale", { id: "ap-stale", messages: [], autoApprove: legacy })).toBe(200);
    // Whatever the file holds now, no code reads the field: allowances come
    // only from the project's permissions rules (permissionApprovals.test.ts).
    expect(await onDisk("ap-stale")).toBeDefined();
  });

  it("settling a dead run after a restart leaves it alone", async () => {
    const now = Date.now();
    await writeSession("ap-dead", {
      id: "ap-dead",
      title: "t",
      createdAt: now,
      updatedAt: now,
      revision: 1,
      messages: started,
      plan: null,
      autoApprove: legacy,
      run: { status: "running", startedAt: 1, owner: { pid: process.pid + 1, port: 5175, checkedAt: now - 60_000 } },
    });
    expect(await settleSession("ap-dead")).toBe(true);
    const saved = await onDisk("ap-dead");
    expect(saved.run).toBeUndefined();
  });
});