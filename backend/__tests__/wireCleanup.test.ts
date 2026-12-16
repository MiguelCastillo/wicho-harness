// Wire recordings are deleted once they started more than 3 days ago, unless
// marked keep (backend/platform/wireRecording.ts: pruneRecordings, run at
// server start and hourly by startRecordingCleanup). setKeep / setChatKeep
// mark and unmark; deleteRecording / deleteChatRecordings delete on request.
// The clock is fake throughout: recordings are started at chosen times and
// the cleanup is given the time to judge by.
import { existsSync, readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// A home of this file's own: the cleanup deletes across the whole wire
// folder, which must not touch recordings other test files are writing.
const home = vi.hoisted(() => ({ dir: "" }));
vi.mock("node:os", async (importOriginal) => {
  const actual = await importOriginal<typeof import("node:os")>();
  const fs = await import("node:fs");
  const nodePath = await import("node:path");
  home.dir = fs.realpathSync(fs.mkdtempSync(nodePath.join(actual.tmpdir(), "wicho-home-")));
  return { ...actual, homedir: () => home.dir, default: { ...actual, homedir: () => home.dir } };
});

const w = await import("../platform/wireRecording.ts");
const { remove } = await import("../io/fs.ts");

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.parse("2030-01-10T12:00:00Z");

// A finished recording that started `ago` ms before NOW.
async function recorded(chat: string, id: string, ago: number) {
  const rec = w.startRecording({ id, chat, connector: "c", method: "POST", path: "/v1/messages" }, () => NOW - ago);
  rec.response(200, undefined);
  rec.chunk(new TextEncoder().encode("data: x\n\n"));
  await rec.end("done");
}

const dirOf = (chat: string, id: string) => path.join(w.wireDir(), chat, id);
const has = (chat: string, id: string) => existsSync(dirOf(chat, id));
const metaOf = (chat: string, id: string) => JSON.parse(readFileSync(path.join(dirOf(chat, id), "meta.json"), "utf8"));

beforeEach(async () => {
  await remove(w.wireDir(), { recursive: true, force: true }, { why: "test.reset" });
});
afterEach(() => {
  w.stopRecordingCleanup();
  vi.useRealTimers();
});

describe("wire recording cleanup", () => {
  it("deletes old unkept recordings and leaves kept and recent ones", async () => {
    await recorded("chat-a", "old1", 4 * DAY);
    await recorded("chat-a", "oldkept", 10 * DAY);
    await recorded("chat-a", "recent", 2 * DAY);
    await recorded("chat-b", "old2", 3 * DAY + 1000);
    await recorded(w.NO_CHAT, "old3", 5 * DAY);
    await recorded("chat-c", "edge", 3 * DAY); // exactly 3 days: not yet older
    expect(await w.setKeep("chat-a", "oldkept", true)).toBe(true);

    expect(await w.pruneRecordings(NOW)).toEqual({ removed: 3, kept: 1 });
    expect(has("chat-a", "old1")).toBe(false);
    expect(has("chat-b", "old2")).toBe(false);
    expect(has(w.NO_CHAT, "old3")).toBe(false);
    expect(has("chat-a", "oldkept")).toBe(true);
    expect(has("chat-a", "recent")).toBe(true);
    expect(has("chat-c", "edge")).toBe(true);
    // A chat whose last recording went loses its folder too.
    expect(readdirSync(w.wireDir()).sort()).toEqual(["chat-a", "chat-c"]);

    // A day later the recent one is still within 3 days; the edge one is not.
    expect(await w.pruneRecordings(NOW + DAY - 1)).toEqual({ removed: 1, kept: 1 });
    expect(has("chat-c", "edge")).toBe(false);
    expect(has("chat-a", "recent")).toBe(true);
  });

  it("deletes a kept recording once it is unmarked, and marks a whole chat at once", async () => {
    await recorded("chat-k", "r1", 4 * DAY);
    await recorded("chat-k", "r2", 5 * DAY);
    await recorded("chat-other", "r3", 5 * DAY);
    expect(await w.setChatKeep("chat-k", true)).toBe(2);
    expect(metaOf("chat-k", "r1").keep).toBe(true);
    expect(metaOf("chat-other", "r3").keep).toBe(false);

    expect(await w.pruneRecordings(NOW)).toEqual({ removed: 1, kept: 2 });
    expect(has("chat-k", "r1") && has("chat-k", "r2")).toBe(true);

    expect(await w.setKeep("chat-k", "r1", false)).toBe(true);
    expect(await w.pruneRecordings(NOW)).toEqual({ removed: 1, kept: 1 });
    expect(has("chat-k", "r1")).toBe(false);
    expect(has("chat-k", "r2")).toBe(true);

    expect(await w.setChatKeep("chat-k", false)).toBe(1);
    await w.pruneRecordings(NOW);
    expect(existsSync(path.join(w.wireDir(), "chat-k"))).toBe(false);
    // Marking what isn't there says so.
    expect(await w.setKeep("chat-k", "r2", true)).toBe(false);
    expect(await w.setChatKeep("chat-none", true)).toBe(0);
  });

  it("deletes one recording or a chat's, kept ones included, on request", async () => {
    await recorded("chat-d", "d1", 0);
    await recorded("chat-d", "d2", 0);
    await recorded("chat-d", "d3", 0);
    await recorded(w.NO_CHAT, "n1", 0);
    await w.setKeep("chat-d", "d2", true);

    expect(await w.deleteRecording("chat-d", "d1")).toBe(true);
    expect(await w.deleteRecording("chat-d", "d1")).toBe(false);
    expect(has("chat-d", "d1")).toBe(false);
    expect(has("chat-d", "d2")).toBe(true);

    expect(await w.deleteChatRecordings("chat-d")).toBe(2);
    expect(existsSync(path.join(w.wireDir(), "chat-d"))).toBe(false);
    expect(await w.deleteChatRecordings("chat-d")).toBe(0);
    expect(has(w.NO_CHAT, "n1")).toBe(true);
  });

  it("refuses an unsafe chat or id instead of falling back to no-chat", async () => {
    await recorded(w.NO_CHAT, "n1", 10 * DAY);
    await expect(w.deleteChatRecordings("../..")).rejects.toThrow();
    await expect(w.deleteRecording("chat", "../n1")).rejects.toThrow();
    await expect(w.setKeep("a/b", "n1", true)).rejects.toThrow();
    await expect(w.setChatKeep("", true)).rejects.toThrow();
    expect(has(w.NO_CHAT, "n1")).toBe(true);
    expect(metaOf(w.NO_CHAT, "n1").keep).toBe(false);
  });

  it("leaves a recording still being written, keeps a mark set while it runs, and stops one deleted mid-way", async () => {
    // Started (by its clock) long ago but still running.
    const running = w.startRecording({ id: "live1", chat: "chat-l", connector: "c", method: "POST", path: "/v1/messages" }, () => NOW - 9 * DAY);
    running.response(200, undefined);
    expect(await w.pruneRecordings(NOW)).toEqual({ removed: 0, kept: 0 });
    expect(await w.setKeep("chat-l", "live1", true)).toBe(true);
    running.chunk(new TextEncoder().encode("more"));
    await running.end("done");
    expect(metaOf("chat-l", "live1")).toMatchObject({ keep: true, outcome: "done" });
    // Unmarked after it ended, it goes on the next pass.
    await w.setKeep("chat-l", "live1", false);
    expect(await w.pruneRecordings(NOW)).toEqual({ removed: 1, kept: 0 });

    const cut = w.startRecording({ id: "live2", chat: "chat-l", connector: "c", method: "POST", path: "/v1/messages" }, () => NOW);
    cut.response(200, undefined);
    expect(await w.deleteRecording("chat-l", "live2")).toBe(true);
    // Writes after the delete don't bring the folder back.
    cut.chunk(new TextEncoder().encode("late"));
    await cut.end("done");
    expect(has("chat-l", "live2")).toBe(false);
  });

  it("runs at start and then every hour", async () => {
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval"] });
    let clock = NOW;
    await recorded("chat-t", "t1", 4 * DAY);
    await recorded("chat-t", "t2", 3 * DAY - w.CLEANUP_EVERY_MS / 2);

    expect(await w.startRecordingCleanup(() => clock)).toEqual({ removed: 1, kept: 0 });
    expect(has("chat-t", "t1")).toBe(false);
    expect(has("chat-t", "t2")).toBe(true);

    // An hour on, t2 is past 3 days and the timer's pass deletes it.
    clock += w.CLEANUP_EVERY_MS;
    vi.advanceTimersByTime(w.CLEANUP_EVERY_MS);
    // Shares the pass the timer started (one pass at a time).
    expect(await w.pruneRecordings(clock)).toEqual({ removed: 1, kept: 0 });
    expect(has("chat-t", "t2")).toBe(false);

    // Starting again replaces the timer instead of adding one.
    await w.startRecordingCleanup(() => clock);
    expect(vi.getTimerCount()).toBe(1);
  });
});
