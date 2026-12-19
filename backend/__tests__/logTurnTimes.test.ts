// Request times and token counts from the server log
// (backend/sessions/logTurnTimes.ts), with a fake log reader: an id's
// upstream.end `ms` and `tokens` are found, anything missing stays missing,
// only the days an id could have ended on are read, and nothing but
// server-<day>.log files is ever opened (an audit file's name included).
import { describe, expect, it } from "vitest";
import { type ServerLogReader, requestIds, upstreamRequests } from "../sessions/logTurnTimes.ts";

// An id as track() makes it: the time in base 36, then a two-character serial.
const idAt = (iso: string, serial = "00") => `${Date.parse(iso).toString(36)}${serial}`;
const end = (id: string, ms?: number, extra: Record<string, unknown> = {}) =>
  JSON.stringify({ t: "x", pid: 1, event: "upstream.end", id, outcome: "done", ...(ms !== undefined ? { ms } : {}), ...extra });
// Tokens as upstreamLog.ts writes them, cacheWrite included.
const tokens = (input: number, cacheRead: number, output: number) => ({ tokens: { input, cacheRead, cacheWrite: 0, output } });

function fakeLog(files: Record<string, string>) {
  const reads: string[] = [];
  const reader: ServerLogReader = {
    list: async () => Object.keys(files),
    read: async (name) => {
      reads.push(name);
      if (!(name in files)) throw new Error("ENOENT");
      return files[name];
    },
  };
  return { reader, reads };
}

// Each id's time alone, for the tests about finding lines.
const times = async (ids: string[], reader: ServerLogReader) =>
  Object.fromEntries([...(await upstreamRequests(ids, reader))].map(([id, r]) => [id, r.ms]));

describe("requests from the server log", () => {
  it("finds each id's request time on its upstream.end line", async () => {
    const a = idAt("2030-03-04T10:00:00Z", "01");
    const b = idAt("2030-03-04T11:00:00Z", "02");
    const { reader } = fakeLog({
      "server-2030-03-04.log": [
        JSON.stringify({ event: "upstream.start", id: a }),
        "not json at all",
        end(a, 1800),
        JSON.stringify({ event: "server.start", id: b, ms: 9 }),
        end(b, 4462),
      ].join("\n"),
    });
    expect(await times([a, b], reader)).toEqual({ [a]: 1800, [b]: 4462 });
  });

  it("finds each id's token counts next to its time: sent fresh, sent from the cache, written", async () => {
    const a = idAt("2030-03-04T10:00:00Z", "01");
    const { reader } = fakeLog({ "server-2030-03-04.log": end(a, 10_586, tokens(6972, 13_550, 1431)) });
    expect(Object.fromEntries(await upstreamRequests([a], reader))).toEqual({
      [a]: { ms: 10_586, tokens: { input: 6972, cacheRead: 13_550, output: 1431 } },
    });
  });

  it("keeps a line's time but no counts when its tokens are missing or not all counts", async () => {
    const none = idAt("2030-03-04T10:00:00Z", "01");
    const partial = idAt("2030-03-04T10:00:00Z", "02");
    const bad = idAt("2030-03-04T10:00:00Z", "03");
    const { reader } = fakeLog({
      "server-2030-03-04.log": [
        end(none, 500),
        end(partial, 600, { tokens: { input: 10, output: 3 } }),
        end(bad, 700, { tokens: { input: 10, cacheRead: -1, output: "3" } }),
      ].join("\n"),
    });
    const found = await upstreamRequests([none, partial, bad], reader);
    expect(Object.fromEntries(found)).toEqual({ [none]: { ms: 500 }, [partial]: { ms: 600 }, [bad]: { ms: 700 } });
  });

  it("keeps a line's counts when its time is missing", async () => {
    const a = idAt("2030-03-04T10:00:00Z", "01");
    const { reader } = fakeLog({ "server-2030-03-04.log": end(a, undefined, tokens(1, 2, 3)) });
    expect(Object.fromEntries(await upstreamRequests([a], reader))).toEqual({ [a]: { tokens: { input: 1, cacheRead: 2, output: 3 } } });
  });

  it("leaves an id out when the log or its line is missing, or the line has neither time nor counts", async () => {
    const gone = idAt("2030-03-01T10:00:00Z"); // its day's log was pruned
    const noLine = idAt("2030-03-04T10:00:00Z", "03");
    const noMs = idAt("2030-03-04T10:00:00Z", "04");
    const bad = idAt("2030-03-04T10:00:00Z", "05");
    const { reader } = fakeLog({
      "server-2030-03-04.log": [end(noMs), end(bad, -5), end(idAt("2030-03-04T10:00:00Z", "99"), 10, tokens(1, 1, 1))].join("\n"),
    });
    expect((await upstreamRequests([gone, noLine, noMs, bad], reader)).size).toBe(0);
  });

  it("answers nothing when the log folder can't be listed or a file can't be read", async () => {
    const id = idAt("2030-03-04T10:00:00Z");
    const broken: ServerLogReader = { list: async () => { throw new Error("EACCES"); }, read: async () => end(id, 5) };
    expect((await upstreamRequests([id], broken)).size).toBe(0);
    const unreadable: ServerLogReader = { list: async () => ["server-2030-03-04.log"], read: async () => { throw new Error("EACCES"); } };
    expect((await upstreamRequests([id], unreadable)).size).toBe(0);
  });

  it("reads only the day an id was made and the day after, and only server logs", async () => {
    const late = idAt("2030-03-04T23:59:30Z");
    const { reader, reads } = fakeLog({
      "server-2030-03-03.log": end(late, 1),
      "server-2030-03-04.log": "",
      "server-2030-03-05.log": end(late, 45_000),
      "server-2030-03-06.log": end(late, 2),
      "audit-2030-03-04.log": end(late, 3),
      "notes.txt": end(late, 4),
    });
    expect(await times([late], reader)).toEqual({ [late]: 45_000 });
    expect(reads.sort()).toEqual(["server-2030-03-04.log", "server-2030-03-05.log"]);
  });

  it("searches every server log for an id that doesn't say when it was made, and still never an audit file", async () => {
    const { reader, reads } = fakeLog({
      "server-2030-03-03.log": "",
      "server-2030-03-04.log": end("req-1", 700),
      "audit-2030-03-04.log": end("req-1", 3, tokens(9, 9, 9)),
    });
    expect(Object.fromEntries(await upstreamRequests(["req-1"], reader))).toEqual({ "req-1": { ms: 700 } });
    expect(reads).not.toContain("audit-2030-03-04.log");
  });

  it("never touches the log when there is nothing to look up", async () => {
    const { reader, reads } = fakeLog({ "server-2030-03-04.log": "" });
    expect((await upstreamRequests([], reader)).size).toBe(0);
    expect(reads).toEqual([]);
  });

  it("looks up every assistant message that saved a request id, timed or not", () => {
    expect(
      requestIds({
        messages: [
          { role: "user", content: "go", replyLog: { requestId: "u1" } },
          { role: "assistant", content: "a", replyLog: { requestId: "old1" } },
          { role: "assistant", content: "b", turnMs: 900, replyLog: { requestId: "new1" } },
          { role: "assistant", content: "c" },
          { role: "assistant", content: "d", replyLog: { requestId: "" } },
          null,
        ],
      }),
    ).toEqual(["old1", "new1"]);
    expect(requestIds({})).toEqual([]);
  });
});
