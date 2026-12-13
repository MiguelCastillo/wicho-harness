import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { collectTimeline } from "../why/timeline";

const ID = "aaaa1111-2222-3333-4444-555566667777";
const j = (o: object) => JSON.stringify(o);

function fixture() {
  const root = mkdtempSync(path.join(os.tmpdir(), "why-tl-"));
  mkdirSync(path.join(root, "logs"));
  mkdirSync(path.join(root, "audit"));
  writeFileSync(
    path.join(root, "logs", "server-2026-11-17.log"),
    [
      j({ t: "2026-11-17T10:00:00.000Z", pid: 1, event: "server.start", mode: "prod", cwd: "/secret/path" }),
      j({ t: "2026-11-17T10:45:00.000Z", pid: 2, event: "server.start", mode: "dev" }),
      j({ t: "2026-11-17T10:48:00.000Z", pid: 1, event: "server.close", runs: [ID], reason: "reload" }),
      j({ t: "2026-11-17T10:49:00.000Z", pid: 3, event: "server.start", mode: "dev" }),
      j({ t: "2026-11-17T10:30:00.000Z", pid: 1, event: "chat.note", session: ID, prompt: "SECRET PROMPT", apiKey: "sk-123" }),
      "not json " + ID,
    ].join("\n"),
  );
  writeFileSync(
    path.join(root, "audit", "audit-2026-11-17.log"),
    [
      j({ t: "2026-11-17T10:47:00.000Z", pid: 1, event: "run.abort", session: ID, kind: "restart", command: "rm -rf /", text: "reply text here" }),
      j({ t: "2026-11-17T10:20:00.000Z", pid: 2, event: "run.abort", session: "other-chat", kind: "stopped" }),
    ].join("\n"),
  );
  return root;
}

describe("collectTimeline", () => {
  it("sorts chat lines and lifecycle lines of involved processes by time", async () => {
    const r = await collectTimeline(ID, { root: fixture() });
    expect(r.entries.map((e) => `${e.pid}:${e.event}`)).toEqual([
      "1:server.start",
      "1:chat.note",
      "1:run.abort",
      "1:server.close",
    ]);
    expect(r.pids).toEqual([1]);
  });

  it("keeps only chat lines inside the window, and lifecycle lines of the processes left", async () => {
    const root = fixture();
    const win = { from: Date.parse("2026-11-17T10:43:00Z"), to: Date.parse("2026-11-17T10:53:00Z") };
    const r = await collectTimeline(ID, { root, window: win });
    expect(r.entries.map((e) => e.event)).toEqual(["server.start", "run.abort", "server.close"]);
  });

  it("never prints prompts, text, commands, paths or keys", async () => {
    const r = await collectTimeline(ID, { root: fixture() });
    const all = r.entries.map((e) => e.line).join("\n");
    for (const bad of ["SECRET PROMPT", "sk-123", "reply text", "rm -rf", "/secret/path"]) expect(all).not.toContain(bad);
    expect(all).toContain("kind=restart");
    expect(all).toContain("reason=reload");
  });

  it("reports what is missing", async () => {
    const r = await collectTimeline(ID, { root: fixture() });
    expect(r.missing.join(" ")).toContain("No run started or ended events");
    expect(r.missing.join(" ")).toContain("No settle event");
    const none = await collectTimeline("zzzz", { root: fixture() });
    expect(none.entries).toEqual([]);
    expect(none.missing[0]).toContain("carries this chat's id");
  });

  it("folds a run of the same line into one with a count, and keeps different lines apart", async () => {
    const root = fixture();
    const lines = [0, 1, 2].map((i) => j({ t: `2026-11-17T10:46:0${i}.000Z`, pid: 1, event: "io.exec", session: ID, request: `r${i}`, why: "git.status" }));
    lines.push(j({ t: "2026-11-17T10:46:05.000Z", pid: 1, event: "io.exec", session: ID, request: "r9", why: "terminal.run" }));
    writeFileSync(path.join(root, "audit", "audit-2026-11-17-b.log"), lines.join("\n"));
    const r = await collectTimeline(ID, { root });
    const exec = r.entries.filter((e) => e.event === "io.exec");
    expect(exec).toHaveLength(2);
    expect(exec[0].line).toContain("(3 times, last at 2026-11-17T10:46:02.000Z)");
    expect(exec[1].line).toContain("why=terminal.run");
    expect(exec[1].line).not.toContain("times");
  });

  it("shows connection lines of involved processes, one short line each, without agents", async () => {
    const root = fixture();
    const device = { address: "192.168.1.20", agent: "Mozilla/5.0 (iPhone; CPU iPhone OS) SECRET-AGENT" };
    writeFileSync(
      path.join(root, "logs", "server-2026-11-17-b.log"),
      [
        j({ t: "2026-11-17T10:40:00.000Z", pid: 1, event: "events.open", stream: "app", conn: "ab12cd34", device, http: "2.0" }),
        j({ t: "2026-11-17T10:48:00.500Z", pid: 1, event: "events.close", stream: "app", conn: "ab12cd34", device, http: "2.0", ms: 480500, why: "shutdown" }),
        j({ t: "2026-11-17T10:49:00.100Z", pid: 3, event: "network.refused", why: "not-ready", address: "192.168.1.20", ms: 120 }),
        j({ t: "2026-11-17T10:49:00.300Z", pid: 3, event: "network.ready", ms: 300, otherDevices: true }),
        j({
          t: "2026-11-17T10:49:20.000Z", pid: 3, event: "page.connection", receivedAt: Date.parse("2026-11-17T10:49:20.000Z"), device,
          entries: [{ t: Date.parse("2026-11-17T10:48:00.600Z"), kind: "error", stream: "app", readyState: 0, msSinceDrop: null }],
        }),
      ].join("\n"),
    );
    const r = await collectTimeline(ID, { root });
    const conn = r.entries.filter((e) => /^(events|network|page)\./.test(e.event));
    // Only process 1 wrote about the chat, so process 3's lines are left out.
    expect(conn.map((e) => e.event)).toEqual(["events.open", "events.close"]);
    expect(conn[1].fields).toBe("stream=app device=192.168.1.20 conn=ab12cd34 http=2.0 ms=480500 why=shutdown");
    expect(r.entries.map((e) => e.line).join("\n")).not.toContain("SECRET-AGENT");
  });

  it("with a window, shows connection lines of every process in order, a page report split per moment", async () => {
    const root = fixture();
    const device = { address: "192.168.1.20", agent: "phone" };
    writeFileSync(
      path.join(root, "logs", "server-2026-11-17-b.log"),
      [
        j({ t: "2026-11-17T10:30:00.000Z", pid: 1, event: "events.open", stream: "app", conn: "old00000", device, http: "2.0" }),
        j({ t: "2026-11-17T10:48:00.500Z", pid: 1, event: "events.close", stream: "session", conn: "ab12cd34", device, http: "1.1", ms: 9000, why: "shutdown" }),
        j({ t: "2026-11-17T10:49:00.100Z", pid: 3, event: "network.refused", why: "not-ready", address: "192.168.1.20", ms: 120, skipped: 2 }),
        j({ t: "2026-11-17T10:49:00.300Z", pid: 3, event: "network.ready", ms: 300, otherDevices: true }),
        j({
          t: "2026-11-17T10:49:20.000Z", pid: 3, event: "page.connection", receivedAt: Date.parse("2026-11-17T10:49:20.000Z"), device,
          entries: [
            { t: Date.parse("2026-11-17T10:48:00.600Z"), kind: "error", stream: "app", readyState: 0, msSinceDrop: null },
            { t: Date.parse("2026-11-17T10:49:14.000Z"), kind: "open", stream: "app", readyState: 1, msSinceDrop: 13400 },
          ],
          dropped: 3,
        }),
      ].join("\n"),
    );
    const win = { from: Date.parse("2026-11-17T10:43:00Z"), to: Date.parse("2026-11-17T10:53:00Z") };
    const r = await collectTimeline(ID, { root, window: win });
    const conn = r.entries.filter((e) => /^(events|network|page)\./.test(e.event)).map((e) => `${e.pid}:${e.event} ${e.fields}`);
    expect(conn).toEqual([
      "1:events.close stream=session device=192.168.1.20 conn=ab12cd34 http=1.1 ms=9000 why=shutdown",
      "3:page.connection stream=app device=192.168.1.20 kind=error state=0",
      "3:network.refused device=192.168.1.20 why=not-ready ms=120 skipped=2",
      "3:network.ready ms=300 otherDevices=true",
      "3:page.connection stream=app device=192.168.1.20 kind=open state=1 sinceDrop=13400",
      "3:page.connection device=192.168.1.20 dropped=3",
    ]);
  });

  it("takes extra sources from a list", async () => {
    const extra = { name: "extra", read: async () => ({ chat: [{ t: "2026-11-17T11:00:00.000Z", pid: 9, event: "run.start", session: ID }], lifecycle: [] }) };
    const r = await collectTimeline(ID, { root: fixture(), sources: [extra] });
    expect(r.entries.map((e) => e.source)).toEqual(["extra"]);
  });
});
