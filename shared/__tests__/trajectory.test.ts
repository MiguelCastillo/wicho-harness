import { describe, expect, it } from "vitest";
import { readTrajectory } from "../sessions/trajectory.ts";
import type { TrajectoryEvent } from "../sessions/trajectory.ts";
import type { ChatMessage, Session } from "../types/index.ts";

// Small fixed chats: the reader is pure, so every case is a few messages and
// what comes out is checked exactly — order, kinds, saved fields, and the
// fields that stay missing when the chat never saved them.

function chat(messages: ChatMessage[], extra: Partial<Session> = {}): Session {
  return {
    id: "s1",
    title: "t",
    model: "m",
    messages,
    contextStart: 0,
    attachments: [],
    usage: null,
    failed: null,
    plan: null,
    ...extra,
  };
}

const user = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "user", content, ...extra });
const assistant = (content: string, extra: Partial<ChatMessage> = {}): ChatMessage => ({ role: "assistant", content, ...extra });
const tool = (toolCallId: string, content: string, extra: Partial<ChatMessage> = {}): ChatMessage =>
  ({ role: "tool", content, toolCallId, ...extra });

describe("a plain chat", () => {
  it("reads the messages into ordered events with their saved facts", () => {
    const t = readTrajectory(chat([
      user("hi"),
      assistant("", { toolCalls: [{ id: "c1", name: "read_file", arguments: '{"path":"a.txt"}' }] }),
      tool("c1", "contents", { stats: { ms: 30 }, callMs: 30 }),
      assistant("done", {
        model: "m1",
        reasoning: "think",
        turnMs: 400,
        took: { ms: 1200, clientTps: 10, serverTps: 20 },
        replyLog: { stopReason: "end_turn", outputTokens: 42, requestId: "r1" },
      }),
    ]));

    expect(t.events.map((e) => e.kind)).toEqual(["user", "model", "tool", "model"]);
    expect(t.groups).toEqual([]);

    const first = t.events[0];
    expect(first).toMatchObject({ kind: "user", index: 0, text: "hi" });

    const caller = t.events[1];
    expect(caller).toMatchObject({ kind: "model", index: 1, text: "" });

    const call = t.events[2];
    expect(call).toMatchObject({
      kind: "tool", index: 1, callId: "c1", name: "read_file", arguments: '{"path":"a.txt"}',
      result: "contents", resultIndex: 2, ok: true, timeMs: 30, runMs: 30,
    });

    const last = t.events[3];
    expect(last).toMatchObject({
      kind: "model", index: 3, text: "done", model: "m1", reasoningLength: 5,
      stopReason: "end_turn", outputTokens: 42, requestId: "r1",
      timeMs: 400, replyMs: 1200, clientTps: 10, serverTps: 20,
    });

    expect(t.totals).toEqual({
      userMessages: 1, modelTurns: 2, toolCalls: 1, failedToolCalls: 0, markers: 0,
      outputTokens: 42, replyMs: 1200, turnMs: 400, toolMs: 30, toolRunTimes: 0,
      // No log given: the second turn's written tokens come from its saved
      // message; neither turn has sent counts.
      tokens: { fresh: null, reused: null, written: 42, total: 42, turnsWithoutCounts: 2 },
    });
  });

  it("gives a tool its whole call time, approval wait included, and keeps the run time apart", () => {
    const t = readTrajectory(chat([
      assistant("", { toolCalls: [{ id: "c1", name: "run_command", arguments: "{}" }] }),
      tool("c1", "ok", { stats: { ms: 50 }, callMs: 8050 }),
    ]));
    const [approved] = t.events.filter((e) => e.kind === "tool") as Extract<TrajectoryEvent, { kind: "tool" }>[];
    // `callMs` always wins over the run time, and is not marked.
    expect(approved).toMatchObject({ timeMs: 8050, runMs: 50 });
    expect(approved.timeFrom).toBeUndefined();
    expect(t.totals).toMatchObject({ toolMs: 8050, toolRunTimes: 0 });
  });

  it("times an older call by its saved run time, marked as run time, and leaves an unsaved one untimed", () => {
    const t = readTrajectory(chat([
      assistant("", { toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }, { id: "c2", name: "grep", arguments: "{}" }, { id: "c3", name: "ls", arguments: "{}" }] }),
      tool("c1", "old result", { stats: { ms: 20 } }),
      tool("c2", "no stats saved"),
      tool("c3", "new result", { stats: { ms: 5 }, callMs: 900 }),
    ]));
    const [old, bare, fresh] = t.events.filter((e) => e.kind === "tool") as Extract<TrajectoryEvent, { kind: "tool" }>[];
    // A result saved before call times existed: its run time, which leaves
    // out an approval wait, and says so.
    expect(old).toMatchObject({ timeMs: 20, runMs: 20, timeFrom: "run" });
    // Nothing saved: no time, never zero.
    expect(bare.timeMs).toBeUndefined();
    expect(bare.timeFrom).toBeUndefined();
    expect(fresh).toMatchObject({ timeMs: 900, runMs: 5 });
    expect(fresh.timeFrom).toBeUndefined();
    expect(t.totals).toMatchObject({ toolMs: 920, toolRunTimes: 1 });
  });

  it("marks a failed call and leaves a call without a result without ok", () => {
    const t = readTrajectory(chat([
      user("go"),
      assistant("", { toolCalls: [{ id: "c1", name: "read_file", arguments: "{}" }, { id: "c2", name: "run_command", arguments: "{}", started: true }] }),
      tool("c1", "Error: no such file"),
    ]));

    const [fail, open] = t.events.filter((e) => e.kind === "tool") as Extract<TrajectoryEvent, { kind: "tool" }>[];
    expect(fail).toMatchObject({ callId: "c1", ok: false, result: "Error: no such file" });
    expect(open).toMatchObject({ callId: "c2", started: true });
    expect(open.result).toBeUndefined();
    expect(open.ok).toBeUndefined();
    expect(t.totals.failedToolCalls).toBe(1);
    expect(t.totals.toolCalls).toBe(2);
  });

  it("leaves times and tokens out when the chat saved none, and sums only what it saved", () => {
    const t = readTrajectory(chat([user("hi"), assistant("no stats here")]));
    const model = t.events[1];
    expect(model).toMatchObject({ kind: "model", text: "no stats here" });
    expect((model as { timeMs?: number }).timeMs).toBeUndefined();
    expect(t.totals).toMatchObject({ replyMs: null, turnMs: null, toolMs: null, outputTokens: null });

    const two = readTrajectory(chat([
      assistant("a", { took: { ms: 300 }, turnMs: 250 }),
      assistant("b", { took: { ms: 200 }, replyLog: { outputTokens: 7 } }),
      assistant("c"),
    ]));
    expect(two.totals).toMatchObject({ replyMs: 500, turnMs: 250, outputTokens: 7 });
  });

  it("an old message without a turn time has none: not the reply's, not the thinking's", () => {
    const t = readTrajectory(chat([
      user("hi"),
      assistant("old answer", { stats: { ms: 900, tokens: 30 }, took: { ms: 469_100 } }),
    ]));
    const model = t.events[1] as Extract<TrajectoryEvent, { kind: "model" }>;
    expect(model.timeMs).toBeUndefined();
    expect(model.thinkingMs).toBe(900);
    expect(model.replyMs).toBe(469_100);
    expect(t.totals.turnMs).toBeNull();
    expect(t.totals.replyMs).toBe(469_100);
  });

  it("takes an old turn's time from the server log's times when given, and a saved one always wins", () => {
    const logRequests = new Map([["old", { ms: 1800 }], ["new", { ms: 99_999 }]]);
    const t = readTrajectory(chat([
      assistant("old", { replyLog: { requestId: "old" }, took: { ms: 469_100 } }),
      assistant("new", { turnMs: 700, replyLog: { requestId: "new" } }),
      assistant("unlogged", { replyLog: { requestId: "gone" } }),
      assistant("no id"),
    ]), logRequests);
    const [old, saved, unlogged, noId] = t.events as Extract<TrajectoryEvent, { kind: "model" }>[];
    expect(old).toMatchObject({ timeMs: 1800, timeFrom: "serverLog", replyMs: 469_100 });
    expect(saved).toMatchObject({ timeMs: 700 });
    expect(saved.timeFrom).toBeUndefined();
    expect(unlogged.timeMs).toBeUndefined();
    expect(noId.timeMs).toBeUndefined();
    expect(t.totals.turnMs).toBe(2500);
  });

  it("gives every turn its request's tokens from the server log, written falling back to the saved count", () => {
    const counts = { input: 6972, cacheRead: 13_550, output: 1431 };
    const logRequests = new Map([
      ["old", { ms: 1800, tokens: counts }],
      ["new", { ms: 99_999, tokens: { input: 5, cacheRead: 0, output: 2 } }],
      ["timeOnly", { ms: 300 }],
    ]);
    const t = readTrajectory(chat([
      assistant("old", { replyLog: { requestId: "old", outputTokens: 1400 } }),
      assistant("new", { turnMs: 700, replyLog: { requestId: "new" } }),
      assistant("time only", { replyLog: { requestId: "timeOnly", outputTokens: 9 } }),
      assistant("unlogged", { replyLog: { requestId: "gone" } }),
    ]), logRequests);
    const [old, saved, timeOnly, unlogged] = t.events as Extract<TrajectoryEvent, { kind: "model" }>[];
    // The log's counts win over the saved output count, and reused stays
    // apart from fresh.
    expect(old.tokens).toEqual({ fresh: 6972, reused: 13_550, written: 1431 });
    expect(old.outputTokens).toBe(1400);
    // A turn with its own time still gets its counts from the log.
    expect(saved).toMatchObject({ timeMs: 700 });
    expect(saved.tokens).toEqual({ fresh: 5, reused: 0, written: 2 });
    // No counts in the log: written from the saved message, marked; sent unknown.
    expect(timeOnly.tokens).toEqual({ written: 9, writtenFrom: "saved" });
    // Nothing anywhere: no tokens, never zeros.
    expect(unlogged.tokens).toBeUndefined();
    expect(t.totals.tokens).toEqual({
      fresh: 6977, reused: 13_550, written: 1442, total: 6977 + 13_550 + 1442, turnsWithoutCounts: 2,
    });
  });

  it("keeps every token sum null when no turn had counts, and counts those turns", () => {
    const t = readTrajectory(chat([user("hi"), assistant("a"), assistant("b", { replyLog: { requestId: "gone" } })]), new Map());
    expect(t.totals.tokens).toEqual({ fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 2 });
  });
});

describe("a plan chat", () => {
  const steps = [
    { id: "s1", text: "Do the first thing", status: "done" as const, ms: 500 },
    { id: "s2", text: "Do the second thing", status: "running" as const },
  ];

  it("groups events under each step, with step markers and the step's status", () => {
    const t = readTrajectory(chat([
      user("do the plan"),
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("", { planStep: "s1", toolCalls: [{ id: "c1", name: "list_directory", arguments: "{}" }] }),
      tool("c1", "ok", { planStep: "s1" }),
      user("Do step 2", { planStep: "s2", opensStep: true }),
      assistant("working", { planStep: "s2" }),
    ], { plan: steps }));

    expect(t.groups.map((g) => [g.plan, g.stepId, g.status])).toEqual([
      ["current", "s1", "done"],
      ["current", "s2", "running"],
    ]);
    expect(t.groups[0].ms).toBe(500);
    expect(t.groups[0].text).toBe("Do the first thing");

    // The step's own strip: start marker, the step's messages, end marker.
    expect(t.groups[0].events.map((e) => (e.kind === "marker" ? e.marker : e.kind)))
      .toEqual(["stepStart", "model", "tool", "stepEnd"]);
    expect(t.groups[0].events.find((e) => e.kind === "marker" && e.marker === "stepEnd"))
      .toMatchObject({ status: "done", stepId: "s1" });
    // A running step has no end marker; its group's status says where it stands.
    expect(t.groups[1].events.map((e) => (e.kind === "marker" ? e.marker : e.kind)))
      .toEqual(["stepStart", "model"]);

    // The whole run keeps everything in order, markers included.
    expect(t.events.map((e) => (e.kind === "marker" ? e.marker : e.kind)))
      .toEqual(["user", "stepStart", "model", "tool", "stepEnd", "stepStart", "model"]);
    expect(t.events[0]).toMatchObject({ kind: "user", text: "do the plan" });
    // The two "Do step N" messages are markers, not user events.
    expect(t.totals).toMatchObject({ userMessages: 1, modelTurns: 2, toolCalls: 1, markers: 3 });
  });

  it("gives a step's last turn its own time and puts the reply's time on the step", () => {
    // The shape of the chat that showed the bug: a long step whose closing
    // reply carries the whole reply's time (`took`) next to its own turn time.
    const t = readTrajectory(chat([
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("", { planStep: "s1", turnMs: 3000, stats: { ms: 1000, tokens: 50 }, toolCalls: [{ id: "c1", name: "grep", arguments: "{}" }] }),
      tool("c1", "found", { planStep: "s1", stats: { ms: 40 }, callMs: 40 }),
      assistant("All done.", { planStep: "s1", turnMs: 1800, took: { ms: 469_100 } }),
    ], { plan: [{ id: "s1", text: "x", status: "done", ms: 470_500 }] }));

    const turns = t.groups[0].events.filter((e) => e.kind === "model") as Extract<TrajectoryEvent, { kind: "model" }>[];
    expect(turns.map((e) => e.timeMs)).toEqual([3000, 1800]);
    // The last turn's duration is its own, never the reply's total.
    expect(turns[1].timeMs).not.toBe(469_100);
    expect(turns[1].replyMs).toBe(469_100);
    // Thinking is a separate value, never the turn's time.
    expect(turns[0].thinkingMs).toBe(1000);
    // The reply's whole time goes on the step's group, next to the step's own ms.
    expect(t.groups[0]).toMatchObject({ replyMs: 469_100, ms: 470_500 });
    expect(t.totals).toMatchObject({ replyMs: 469_100, turnMs: 4800, toolMs: 40 });
  });

  it("adds up each step's tokens and the run's, reused apart, with turns missing counts counted", () => {
    const logRequests = new Map([
      ["a1", { ms: 100, tokens: { input: 1000, cacheRead: 5000, output: 200 } }],
      ["a2", { ms: 100, tokens: { input: 300, cacheRead: 6000, output: 50 } }],
      ["b1", { ms: 100, tokens: { input: 40, cacheRead: 0, output: 10 } }],
      ["b2", { ms: 100 }],
    ]);
    const t = readTrajectory(chat([
      user("go"),
      assistant("outside", { replyLog: { requestId: "x0", outputTokens: 3 } }),
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("", { planStep: "s1", replyLog: { requestId: "a1", outputTokens: 999 } }),
      assistant("done 1", { planStep: "s1", replyLog: { requestId: "a2" } }),
      user("Do step 2", { planStep: "s2", opensStep: true }),
      assistant("", { planStep: "s2", replyLog: { requestId: "b1" } }),
      assistant("", { planStep: "s2", replyLog: { requestId: "b2", outputTokens: 7 } }),
      assistant("done 2", { planStep: "s2" }),
    ], { plan: steps }), logRequests);

    const [one, two] = t.groups;
    expect(one.tokens).toEqual({ fresh: 1300, reused: 11_000, written: 250, total: 12_550, turnsWithoutCounts: 0 });
    // b2's log line has a time but no counts: its written comes from the
    // saved message, its sent tokens stay out; "done 2" has nothing at all.
    expect(two.tokens).toEqual({ fresh: 40, reused: 0, written: 17, total: 57, turnsWithoutCounts: 2 });
    // The run adds every turn, the one outside a step included.
    expect(t.totals.tokens).toEqual({ fresh: 1340, reused: 11_000, written: 270, total: 12_610, turnsWithoutCounts: 3 });
  });

  it("gives a step with no counted turn null sums, never zeros", () => {
    const t = readTrajectory(chat([
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("no", { planStep: "s1" }),
    ], { plan: [{ id: "s1", text: "x", status: "running" }, { id: "s2", text: "y", status: "pending" }] }));
    expect(t.groups[0].tokens).toEqual({ fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 1 });
    // A step that hasn't run has no turns to count.
    expect(t.groups[1].tokens).toEqual({ fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 0 });
  });

  it("leaves a step's reply time out when its replies saved none", () => {
    const t = readTrajectory(chat([
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("no", { planStep: "s1", turnMs: 500 }),
    ], { plan: [{ id: "s1", text: "x", status: "running" }] }));
    expect(t.groups[0].replyMs).toBeUndefined();
  });

  it("marks a failed step's end too", () => {
    const t = readTrajectory(chat([
      user("Do step 1", { planStep: "s1", opensStep: true }),
      assistant("no", { planStep: "s1" }),
    ], { plan: [{ id: "s1", text: "x", status: "failed", note: "the check said no" }] }));
    const end = t.groups[0].events.find((e) => e.kind === "marker" && e.marker === "stepEnd");
    expect(end).toMatchObject({ marker: "stepEnd", status: "failed", stepId: "s1" });
    expect(t.groups[0].note).toBe("the check said no");
  });

  it("reads past plans too, oldest first", () => {
    const t = readTrajectory(chat([
      user("Do step 1", { planStep: "p1", opensStep: true }),
      assistant("did it", { planStep: "p1" }),
      user("Do step 2", { planStep: "c1", opensStep: true }),
    ], {
      plan: [{ id: "c1", text: "new plan", status: "pending" }],
      pastPlans: [{ steps: [{ id: "p1", text: "old plan", status: "done", summary: "old step" }], anchor: null, summary: "old" }],
    }));
    expect(t.groups.map((g) => [g.plan, g.stepId])).toEqual([["past:0", "p1"], ["current", "c1"]]);
    // The group carries the step's own summary line, not the plan's.
    expect(t.groups[0].summary).toBe("old step");
    expect(t.groups[0].events.map((e) => (e.kind === "marker" ? e.marker : e.kind))).toEqual(["stepStart", "model", "stepEnd"]);
  });
});

describe("the app's own marks", () => {
  it("reads check-ins, retries, verification and compaction as markers", () => {
    const check = { verdict: "fix" as const, fix: "x", rounds: 1, ms: 10 };
    const t = readTrajectory(chat([
      user("go"),
      user("Checking in…", { checkIn: true }),
      assistant("", { endedEmpty: true }),
      user("again", { retryNote: true }),
      assistant("answer", { answerCheck: check }),
      user("fix this", { answerCheck: check }),
      user("compact", { compaction: true }),
      assistant("summary", { compaction: true }),
      user("aside question", { aside: true }),
    ]));

    const kinds = t.events.map((e) => (e.kind === "marker" ? e.marker : e.kind));
    expect(kinds).toEqual(["user", "checkIn", "model", "retry", "model", "verification", "compaction", "model", "user"]);

    const checkIn = t.events[1];
    expect(checkIn).toMatchObject({ kind: "marker", marker: "checkIn", index: 1, text: "Checking in…" });
    expect(t.events[2]).toMatchObject({ kind: "model", endedEmpty: true });
    expect(t.events[3]).toMatchObject({ kind: "marker", marker: "retry", index: 3 });
    expect(t.events[4]).toMatchObject({
      kind: "model", text: "answer", verification: { verdict: "fix", rounds: 1, ms: 10 },
    });
    expect(t.events[5]).toMatchObject({ kind: "marker", marker: "verification", verdict: "fix", rounds: 1, ms: 10, text: "fix this" });
    expect(t.events[6]).toMatchObject({ kind: "marker", marker: "compaction", index: 6 });
    expect(t.events[7]).toMatchObject({ kind: "model", compaction: true, text: "summary" });
    expect(t.events[8]).toMatchObject({ kind: "user", aside: true });
    expect(t.totals.markers).toBe(4);
    expect(t.totals.userMessages).toBe(2);
  });
});

describe("what the reader does not do", () => {
  it("survives a chat missing its pieces and ignores fields it doesn't know", () => {
    const empty = readTrajectory({} as Session);
    expect(empty.events).toEqual([]);
    expect(empty.groups).toEqual([]);
    expect(empty.totals).toEqual({ userMessages: 0, modelTurns: 0, toolCalls: 0, failedToolCalls: 0, markers: 0, outputTokens: null, replyMs: null, turnMs: null, toolMs: null, toolRunTimes: 0,
      tokens: { fresh: null, reused: null, written: null, total: null, turnsWithoutCounts: 0 },
    });

    const weird = { ...user("hi"), weird: "x", nonsense: 1 } as ChatMessage;
    const t = readTrajectory(chat([
      weird,
      tool("orphan", "nobody asked"),
      { role: "system", content: "prompt" } as ChatMessage,
    ], { plan: undefined, pastPlans: undefined }));
    expect(t.events).toHaveLength(1);
    const event = t.events[0] as unknown as Record<string, unknown>;
    expect(event.kind).toBe("user");
    expect(event.weird).toBeUndefined();
    expect(event.nonsense).toBeUndefined();
  });

  it("never changes the saved chat", () => {
    const session = chat([
      user("hi"),
      assistant("", { toolCalls: [{ id: "c1", name: "x", arguments: "{}" }] }),
      tool("c1", "ok"),
    ], { plan: [{ id: "s1", text: "t", status: "done" }] });
    const before = JSON.stringify(session);
    readTrajectory(session);
    expect(JSON.stringify(session)).toBe(before);
  });
});