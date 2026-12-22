import { beforeEach, describe, expect, it, vi } from "vitest";
import { testHost } from "../../shared/__tests__/testHost.ts";
import type { ChatMessage, PlanStep } from "../../shared/types/index.ts";

// A step that reports itself blocked (report_step_result, finished: false)
// waits for the user exactly like a step that asked after a failed check
// (ask_step_question in a recovery reply): the runner leaves the same step
// behind, so the server's list (allowedActions.ts) offers answering it the
// same way. Answering is the card's "Answer and continue", drawn only with
// 'edit' (the step's answer is a plan change) and 'continue' (the run picks
// it up) both listed. Another server's run lists only Take over; an owner
// that can't be told lists nothing.

const { mockStreamChat } = vi.hoisted(() => ({ mockStreamChat: vi.fn() }));

// The step check's model request goes through the shared client; faked here.
vi.mock("../../shared/api", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../../shared/api")>();
  return { ...actual, streamChat: mockStreamChat };
});

import { runPlan, STEP_CHECK_TOOL, STEP_QUESTION_TOOL, STEP_RESULT_TOOL, STEP_VERDICT_TOOL, type RunPlanCallbacks } from "../../shared/harness/index.ts";
import { sessionActions } from "../sessions/allowedActions.ts";

const CHECK_ANSWER_DEFINITIONS = [{ type: "function", function: { name: STEP_CHECK_TOOL } }];
const missing = () => ({
  toolCalls: [{ id: "check", name: STEP_CHECK_TOOL, arguments: JSON.stringify({ done: false, missing: "main wasn't updated", reason: "It isn't there." }) }],
});

interface Turn {
  report: { finished: boolean; question?: string };
  verdict?: object;
  question?: string; // the recovery reply's ask_step_question
}

// Step 1's replies in order; a reply nobody expected (step 2's) fails the test.
function scriptReplies(turns: Turn[]) {
  const queue = [...turns];
  let n = 0;
  return vi.fn(async (prompt: string, before: ChatMessage[], opts?: { planStep?: string }) => {
    const planStep = opts?.planStep;
    const turn = planStep === "s1" ? queue.shift() : undefined;
    if (!turn) throw new Error(`an unexpected reply for ${planStep}: ${prompt.slice(0, 60)}`);
    n++;
    const added: ChatMessage[] = [
      { role: "user", content: prompt, planStep },
      { role: "assistant", content: "", toolCalls: [{ id: `r${n}`, name: STEP_RESULT_TOOL, arguments: JSON.stringify(turn.report) }], planStep },
      { role: "tool", toolCallId: `r${n}`, content: "Result recorded.", planStep },
    ];
    const answer = turn.verdict
      ? { id: `v${n}`, name: STEP_VERDICT_TOOL, arguments: JSON.stringify(turn.verdict) }
      : turn.question
        ? { id: `q${n}`, name: STEP_QUESTION_TOOL, arguments: JSON.stringify({ question: turn.question }) }
        : null;
    added.push({ role: "assistant", content: "Here is where it stands.", planStep, ...(answer && { toolCalls: [answer] }) });
    if (answer) added.push({ role: "tool", toolCallId: answer.id, content: "Recorded.", planStep });
    return { ok: true, messages: [...before, ...added] };
  });
}

// Runs a two-step plan and returns the plan and messages it leaves behind.
async function run(turns: Turn[], checkSteps: boolean) {
  const planRef = {
    current: [
      { id: "s1", text: "Merge llama/x into main", status: "pending" },
      { id: "s2", text: "Delete the branch", status: "pending" },
    ] as PlanStep[] | null,
  };
  const reply = scriptReplies(turns);
  let messages: ChatMessage[] = [];
  const cb: RunPlanCallbacks = {
    host: testHost,
    connector: { id: "test-connector" } as any,
    model: "test-model",
    abort: null,
    planRunningRef: { current: false },
    setPlanRunning: vi.fn(),
    messages: [],
    planRef,
    // Like the runner's: a patch replaces everything but the step's id and text.
    setStep: (id, patch) => {
      planRef.current = planRef.current!.map((s) => (s.id === id ? { id: s.id, text: s.text, ...patch } : s));
    },
    reply: async (...args) => {
      const r = await reply(...args);
      messages = r.messages;
      return r;
    },
    setError: vi.fn(),
    setAbort: vi.fn(),
    modelLoaded: vi.fn().mockResolvedValue(true),
    models: [{ id: "test-model" }] as any[],
    workingDir: null,
    attachments: [],
    checkCommands: {},
    attachedPaths: () => [],
    sessionId: "test-session",
    modelOptions: {},
    toolDefinitions: [],
    checkAnswerDefinitions: CHECK_ANSWER_DEFINITIONS,
    checkSteps,
  };
  await runPlan(cb);
  return { plan: planRef.current!, messages };
}

const blocked = (checkSteps: boolean) => run([{ report: { finished: false, question: "Merge steps 2 and 3?" } }], checkSteps);

// The question asked after a failed check: the step's reply, the dispute retry
// agreeing with the check, then the recovery reply asking.
const askedAfterCheck = () => {
  mockStreamChat.mockImplementation(async () => missing());
  return run(
    [
      { report: { finished: true } },
      { report: { finished: true }, verdict: { check_was_right: true, step_done_now: false, reason: "Not merged yet." } },
      { report: { finished: true }, question: "Merge steps 2 and 3?" },
    ],
    true,
  );
};

const now = 1_000_000;
const me = "me";
const owner = (over: object = {}) => ({ pid: 1, port: 5173, checkedAt: now - 1000, serverId: me, ...over });
const record = (over: object = {}) => ({ startedAt: now - 5000, owner: owner(), ...over });
const actions = (session: object, runRecord: unknown) => sessionActions(session, runRecord as any, now, me);
// The step without its time, which differs from run to run.
const shape = ({ ms: _ms, ...step }: PlanStep) => step;

beforeEach(() => {
  mockStreamChat.mockReset();
  mockStreamChat.mockImplementation(async () => {
    throw new Error("an unexpected check");
  });
});

describe("a step waiting on its own blocked report", () => {
  it.each([false, true])("is left exactly like a step that asked after a failed check (step check %s)", async (checkSteps) => {
    const own = await blocked(checkSteps);
    mockStreamChat.mockReset();
    const recovery = await askedAfterCheck();
    expect(shape(own.plan[0])).toEqual({ id: "s1", text: "Merge llama/x into main", status: "waiting", note: "Merge steps 2 and 3?" });
    expect(shape(own.plan[0])).toEqual(shape(recovery.plan[0]));
    expect(own.plan[1]).toEqual(recovery.plan[1]);
  });

  it("gets the same list as a question after a failed check, with answering (edit and continue) in it", async () => {
    const own = await blocked(false);
    mockStreamChat.mockReset();
    const recovery = await askedAfterCheck();
    for (const runRecord of [null, record({ owner: owner({ serverId: "other", checkedAt: now - 60_000 }) })]) {
      const got = actions(own, runRecord);
      expect(got).toEqual(actions(recovery, runRecord));
      expect(got).toContain("edit");
      expect(got).toContain("continue");
      expect(got).toContain("rerunStep");
      expect(got).not.toContain("markStepDone");
      expect(got).not.toContain("run");
    }
  });

  it("can't be answered while this server runs the plan; a chat turn lists it as for a question after a failed check", async () => {
    const own = await blocked(false);
    mockStreamChat.mockReset();
    const recovery = await askedAfterCheck();
    const planRun = actions(own, record());
    expect(planRun).not.toContain("continue");
    expect(planRun).not.toContain("rerunStep");
    expect(planRun).toEqual(actions(recovery, record()));
    expect(actions(own, record({ kind: "turn" }))).not.toContain("rerunStep");
    expect(actions(own, record({ kind: "turn" }))).toEqual(actions(recovery, record({ kind: "turn" })));
  });

  it("offers only Take over when another server holds the run, and nothing when the owner is unknown", async () => {
    const own = await blocked(false);
    mockStreamChat.mockReset();
    const recovery = await askedAfterCheck();
    for (const chat of [own, recovery]) {
      expect(actions(chat, record({ owner: owner({ serverId: "other" }) }))).toEqual(["takeOver"]);
      expect(actions(chat, { startedAt: 1 })).toEqual([]); // no owner
      expect(actions(chat, { startedAt: 1, owner: { pid: "x" } })).toEqual([]);
      expect(actions(chat, "garbage")).toEqual([]);
    }
  });
});
