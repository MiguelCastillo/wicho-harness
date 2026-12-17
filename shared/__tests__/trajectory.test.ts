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
      tool("c1", "contents", { stats: { ms: 30 } }),
      assistant("done", {
        model: "m1",
        reasoning: "think",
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
      result: "contents", resultIndex: 2, ok: true, timeMs: 30,
    });

    const last = t.events[3];
    expect(last).toMatchObject({
      kind: "model", index: 3, text: "done", model: "m1", reasoningLength: 5,
      stopReason: "end_turn", outputTokens: 42, requestId: "r1",
      timeMs: 1200, clientTps: 10, serverTps: 20,
    });

    expect(t.totals).toEqual({
      userMessages: 1, modelTurns: 2, toolCalls: 1, failedToolCalls: 0, markers: 0,
      outputTokens: 42, timeMs: 1200,
    });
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
    expect(t.totals.timeMs).toBeNull();
    expect(t.totals.outputTokens).toBeNull();

    const two = readTrajectory(chat([
      assistant("a", { took: { ms: 300 } }),
      assistant("b", { took: { ms: 200 }, replyLog: { outputTokens: 7 } }),
      assistant("c"),
    ]));
    expect(two.totals.timeMs).toBe(500);
    expect(two.totals.outputTokens).toBe(7);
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
    expect(empty.totals).toEqual({ userMessages: 0, modelTurns: 0, toolCalls: 0, failedToolCalls: 0, markers: 0, outputTokens: null, timeMs: null });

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