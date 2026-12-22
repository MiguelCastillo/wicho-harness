import { describe, expect, it } from "vitest";
import { STEP_STOP_KINDS } from "../../shared/harness/index.ts";
import type { ChatMessage, PlanStep } from "../../shared/types/index.ts";
import { allowedActions, holderKind, planState, sessionActions, type Holder, type PlanState } from "../sessions/allowedActions.ts";

const step = (status: PlanStep["status"], note?: string): PlanStep => ({ id: status + (note ?? ""), text: "t", status, ...(note ? { note } : {}) }) as PlanStep;
const list = (s: ReadonlySet<string>) => [...s].sort();

const base = { loaded: true, canClone: true, hasModel: true };

describe("planState", () => {
  it("reads a plan's steps", () => {
    expect(planState([step("pending"), step("pending")], false)).toEqual({ finished: false, unfinished: true, started: false, running: false, next: "pending", stopped: false, pickUp: false });
    expect(planState([step("done"), step("disputed"), step("pending")], false)).toMatchObject({ next: "disputed", unfinished: false });
    expect(planState([step("done"), step("done")], false)).toMatchObject({ next: null });
    expect(planState([step("done"), step("pending")], false)).toMatchObject({ unfinished: true, started: true });
    expect(planState([step("pending", "stopped")], false)).toMatchObject({ started: true });
    expect(planState([step("done"), step("done")], false)).toMatchObject({ finished: true, unfinished: false });
    expect(planState([step("done"), step("failed")], true)).toMatchObject({ unfinished: true, running: true });
  });
});

describe("allowedActions", () => {
  const plan = (p: Partial<PlanState>): PlanState => ({ finished: false, unfinished: true, started: false, running: false, next: "pending", stopped: false, pickUp: false, ...p });

  it("offers nothing until the chat is loaded and the holder is known", () => {
    expect(list(allowedActions({ ...base, loaded: false, holder: "none", plan: plan({}) }))).toEqual([]);
    expect(list(allowedActions({ ...base, holder: "unknown", plan: plan({}) }))).toEqual([]);
    expect(list(allowedActions({ ...base, loaded: false, holder: "unknown", plan: null }))).toEqual([]);
  });

  it("offers only Take over while another server holds the run, whatever the plan", () => {
    for (const p of [null, plan({}), plan({ running: true }), plan({ started: true }), plan({ finished: true, unfinished: false })]) {
      expect(list(allowedActions({ ...base, holder: "elsewhere", plan: p }))).toEqual(["takeOver"]);
    }
  });

  it("never offers Approve while another server holds the run or the owner is unknown", () => {
    for (const holder of ["elsewhere", "unknown"] as Holder[]) {
      for (const p of [null, plan({}), plan({ running: true })]) {
        expect(list(allowedActions({ ...base, holder, plan: p }))).not.toContain("approve");
      }
    }
  });

  describe("answerProposal", () => {
    const answers = (over: object) => list(allowedActions({ ...base, proposal: true, holder: "none", plan: plan({ started: true }), ...over })).includes("answerProposal");
    it("is offered when a proposal waits, nothing runs and no one else holds the chat", () => {
      expect(answers({})).toBe(true);
      expect(answers({ plan: null })).toBe(true);
      expect(answers({ plan: plan({ finished: true, unfinished: false }) })).toBe(true);
    });
    it("is absent when there is no proposal", () => {
      expect(answers({ proposal: false })).toBe(false);
      expect(list(allowedActions({ ...base, holder: "none", plan: plan({}) }))).not.toContain("answerProposal");
    });
    it("is absent while a run goes: the plan never changes mid run", () => {
      expect(answers({ holder: "here", plan: plan({ running: true, started: true }) })).toBe(false);
      expect(answers({ holder: "here", plan: plan({ started: true }) })).toBe(false); // a chat turn runs
      expect(answers({ holder: "none", plan: plan({ running: true }) })).toBe(false);
    });
    it("is absent when another server holds the chat or the owner is unknown", () => {
      for (const holder of ["elsewhere", "unknown"] as Holder[]) expect(answers({ holder })).toBe(false);
    });
    it("is absent until the chat is loaded", () => {
      expect(answers({ loaded: false })).toBe(false);
    });
  });

  describe("markStepDone and rerunStep", () => {
    const stuck = (next: PlanState["next"], over: Partial<PlanState> = {}) => plan({ next, unfinished: next === "failed" || next === "waiting", started: true, ...over });
    const has = (p: PlanState | null, holder: Holder, name: string, extra: object = {}) =>
      list(allowedActions({ ...base, holder, plan: p, ...extra })).includes(name);

    it("a disputed next step: both, and no Run or Continue", () => {
      const got = list(allowedActions({ ...base, holder: "none", plan: stuck("disputed") }));
      expect(got).toEqual(["approve", "changeEnvironment", "discard", "edit", "markStepDone", "rerunStep", "resend", "send"]);
    });
    it("a failed next step: both, next to Continue only when it can be picked up", () => {
      const got = list(allowedActions({ ...base, holder: "none", plan: stuck("failed", { stopped: true, pickUp: true }) }));
      expect(got).toContain("markStepDone");
      expect(got).toContain("rerunStep");
      expect(got).toContain("continue");
      const fresh = list(allowedActions({ ...base, holder: "none", plan: stuck("failed", { stopped: true, pickUp: false }) }));
      expect(fresh).toContain("markStepDone");
      expect(fresh).toContain("rerunStep");
      expect(fresh).not.toContain("continue");
    });
    it("a stopped pending step: Rerun always, Continue only when it can be picked up", () => {
      const got = list(allowedActions({ ...base, holder: "none", plan: stuck("pending", { stopped: true, pickUp: true, unfinished: true }) }));
      expect(got).toContain("continue");
      expect(got).toContain("rerunStep");
      expect(got).not.toContain("markStepDone");
      const fresh = list(allowedActions({ ...base, holder: "none", plan: stuck("pending", { stopped: true, pickUp: false, unfinished: true }) }));
      expect(fresh).not.toContain("continue");
      expect(fresh).toContain("rerunStep");
    });
    it("a waiting next step: only Rerun", () => {
      expect(has(stuck("waiting"), "none", "rerunStep")).toBe(true);
      expect(has(stuck("waiting"), "none", "markStepDone")).toBe(false);
    });
    it("a pending or done next step, or no next step: neither", () => {
      for (const next of ["pending", "running", "done", null] as PlanState["next"][]) {
        expect(has(stuck(next), "none", "markStepDone")).toBe(false);
        expect(has(stuck(next), "none", "rerunStep")).toBe(false);
      }
    });
    it("a finished plan or no plan: neither", () => {
      const done = plan({ finished: true, unfinished: false, next: null });
      expect(has(done, "none", "markStepDone")).toBe(false);
      expect(has(done, "none", "rerunStep")).toBe(false);
      expect(has(stuck("disputed", { finished: true }), "none", "markStepDone")).toBe(false);
      expect(has(null, "none", "markStepDone")).toBe(false);
      expect(has(null, "none", "rerunStep")).toBe(false);
    });
    it("a run holds the chat: neither (a plan run, or a chat turn by this server)", () => {
      for (const next of ["disputed", "failed", "waiting"] as PlanState["next"][]) {
        expect(has(stuck(next, { running: true }), "here", "markStepDone")).toBe(false);
        expect(has(stuck(next, { running: true }), "here", "rerunStep")).toBe(false);
        expect(has(stuck(next, { running: true }), "none", "rerunStep")).toBe(false);
        expect(has(stuck(next), "here", "markStepDone")).toBe(false); // a chat turn: edit is listed, these are not
        expect(has(stuck(next), "here", "rerunStep")).toBe(false);
      }
    });
    it("another server holds the chat or the owner is unknown: neither", () => {
      for (const holder of ["elsewhere", "unknown"] as Holder[]) {
        for (const next of ["disputed", "failed", "waiting"] as PlanState["next"][]) {
          expect(has(stuck(next), holder, "markStepDone")).toBe(false);
          expect(has(stuck(next), holder, "rerunStep")).toBe(false);
        }
      }
      expect(has(stuck("disputed"), "none", "markStepDone", { loaded: false })).toBe(false);
    });
  });

  for (const holder of ["none", "here"] as Holder[]) {
    describe(`when ${holder === "none" ? "no one runs it" : "this server runs it"}`, () => {
      // changeEnvironment is checked on its own below; the lists here are about the plan.
      const go = (plan: PlanState | null, extra: object = {}) =>
        list(allowedActions({ ...base, holder, plan, ...extra })).filter((a) => a !== "changeEnvironment");
      it("lists changeEnvironment only when no one runs it", () => {
        for (const p of [null, plan({}), plan({ running: true }), plan({ finished: true, unfinished: false })]) {
          expect(list(allowedActions({ ...base, holder, plan: p })).includes("changeEnvironment")).toBe(holder === "none");
        }
      });

      it("a chat with no plan: send and resend", () => {
        expect(go(null)).toEqual(["approve", "resend", "send"]);
        expect(go(null, { hasModel: false })).toEqual(["approve", "resend"]);
      });
      it("a plan that hasn't started: Run, Edit, Discard", () => {
        expect(go(plan({}))).toEqual(["approve", "discard", "edit", "resend", "run", "send"]);
      });
      it("a plan that has started: Continue instead of Run", () => {
        expect(go(plan({ started: true }))).toEqual(["approve", "continue", "discard", "edit", "resend", "send"]);
      });
      it("a running plan: Pause, and sending even with no model; no Discard, Run or Continue", () => {
        expect(go(plan({ running: true, started: true }), { hasModel: false })).toEqual(["approve", "edit", "pause", "resend", "send"]);
      });
      it("a finished plan: Clone only if it can be cloned; nothing to run, edit or discard", () => {
        const done = plan({ finished: true, unfinished: false, started: true });
        expect(go(done)).toEqual(["approve", "clone", "resend", "send"]);
        expect(go(done, { canClone: false })).toEqual(["approve", "resend", "send"]);
      });
      it("never offers Take over", () => {
        expect(go(plan({}))).not.toContain("takeOver");
        expect(go(null)).not.toContain("takeOver");
      });
    });
  }
});

describe("sessionActions: the holder is decided from the run record", () => {
  const now = 1_000_000;
  const me = "me";
  const owner = (over: object = {}) => ({ pid: 1, port: 5173, checkedAt: now - 1000, serverId: "me", ...over });
  const record = (over: object = {}) => ({ startedAt: now - 5000, owner: owner(), ...over });
  const session = (...statuses: PlanStep["status"][]) => ({ plan: statuses.map((s) => step(s)) });
  // changeEnvironment has its own tests (environmentChange.test.ts); these lists are about the plan.
  const actions = (s: any, run: any) => sessionActions(s, run, now, me).filter((a) => a !== "changeEnvironment");

  it("tells who holds the run", () => {
    expect(holderKind(null, now, me)).toBe("none");
    expect(holderKind(record(), now, me)).toBe("here");
    expect(holderKind(record({ owner: owner({ serverId: "other" }) }), now, me)).toBe("elsewhere");
    expect(holderKind(record({ owner: owner({ serverId: undefined }) }), now, me)).toBe("elsewhere");
    expect(holderKind(record({ owner: owner({ checkedAt: now - 60_000, serverId: "other" }) }), now, me)).toBe("none");
  });

  it("no run: the idle set for an unstarted plan", () => {
    expect(actions(session("pending"), null)).toEqual(["approve", "discard", "edit", "resend", "run", "send"]);
  });

  it("this server's run: Pause, no Run or Discard", () => {
    expect(actions(session("done", "running"), record())).toEqual(["approve", "edit", "pause", "resend", "send"]);
  });

  it("another server owns the run, with a step marked running: only Take over", () => {
    const other = record({ owner: owner({ serverId: "other" }) });
    expect(actions(session("done", "running"), other)).toEqual(["takeOver"]);
    expect(actions({}, other)).toEqual(["takeOver"]);
  });

  it("the other server's owner has gone stale: back to the idle set", () => {
    const stale = record({ owner: owner({ serverId: "other", checkedAt: now - 60_000 }) });
    expect(actions(session("done", "running"), stale)).toEqual(["approve", "discard", "edit", "resend", "send"]);
    expect(actions(session("done", "pending"), stale)).toEqual(["approve", "continue", "discard", "edit", "resend", "send"]);
  });

  it("an unreadable record gives nothing", () => {
    expect(actions(session("pending"), { startedAt: 1 })).toEqual([]); // no owner
    expect(actions(session("pending"), { startedAt: 1, owner: { pid: "x" } })).toEqual([]);
    expect(actions(session("pending"), "garbage")).toEqual([]);
    expect(actions(null, null)).toEqual([]);
  });

  // A thread that is "done, not committed" has every step done, so the server
  // lists the same actions as for a plain finished one (the thread's status
  // never feeds the list); nothing is added, and another or unknown owner removes them.
  it("a finished thread with uncommitted files gets the finished plan's actions, and nothing when the owner is elsewhere or unknown", () => {
    const finished = session("done", "done");
    expect(actions(finished, null)).toEqual(["approve", "clone", "resend", "send"]);
    expect(actions(finished, record({ owner: owner({ serverId: "other" }) }))).toEqual(["takeOver"]);
    expect(actions(finished, { startedAt: 1 })).toEqual([]);
    expect(actions(finished, "garbage")).toEqual([]);
  });

  it("a saved proposal is answerable only when no run holds the chat and the owner is known and this server's", () => {
    const withProposal = { plan: [step("pending")], planProposal: [step("pending")] };
    expect(actions(withProposal, null)).toContain("answerProposal");
    expect(actions({ ...withProposal, planProposal: [] }, null)).not.toContain("answerProposal");
    expect(actions({ ...withProposal, planProposal: null }, null)).not.toContain("answerProposal");
    expect(actions({ plan: [step("pending")] }, null)).not.toContain("answerProposal");
    expect(actions(withProposal, record())).not.toContain("answerProposal"); // this server's plan run
    expect(actions(withProposal, record({ kind: "turn" }))).not.toContain("answerProposal");
    expect(actions(withProposal, record({ owner: owner({ serverId: "other" }) }))).toEqual(["takeOver"]);
    expect(actions(withProposal, { startedAt: 1 })).toEqual([]);
    expect(actions(withProposal, "garbage")).toEqual([]);
    // A dead owner counts as no run.
    expect(actions(withProposal, record({ owner: owner({ serverId: "other", checkedAt: now - 60_000 }) }))).toContain("answerProposal");
  });

  it("a disputed next step: Mark done and Rerun only when no run holds the chat and the owner is known", () => {
    const disputed = session("done", "disputed", "pending");
    const own = (a: string[]) => a.filter((x) => x === "markStepDone" || x === "rerunStep");
    expect(own(actions(disputed, null))).toEqual(["markStepDone", "rerunStep"]);
    expect(actions(disputed, null)).not.toContain("continue"); // the start still refuses it
    expect(actions(disputed, null)).not.toContain("run");
    expect(own(actions(disputed, record()))).toEqual([]); // this server's plan run
    expect(own(actions(disputed, record({ kind: "turn" })))).toEqual([]);
    expect(actions(disputed, record({ owner: owner({ serverId: "other" }) }))).toEqual(["takeOver"]);
    expect(actions(disputed, { startedAt: 1 })).toEqual([]);
    expect(actions(disputed, "garbage")).toEqual([]);
    // A dead owner counts as no run.
    expect(own(actions(disputed, record({ owner: owner({ serverId: "other", checkedAt: now - 60_000 }) })))).toEqual(["markStepDone", "rerunStep"]);
    expect(own(actions(session("done", "pending"), null))).toEqual([]);
    expect(own(actions(session("done", "done"), null))).toEqual([]);
    expect(own(actions(session("failed"), null))).toEqual(["markStepDone", "rerunStep"]);
    expect(own(actions(session("waiting"), null))).toEqual(["rerunStep"]);
  });

  describe("Continue on a stopped step: only when it would pick up where it stopped", () => {
    const stops: Record<(typeof STEP_STOP_KINDS)[number], NonNullable<PlanStep["stopped"]>> = {
      reasoningEnded: { kind: "reasoningEnded" },
      modelError: { kind: "modelError", message: "TypeError: fetch failed" },
      windowFull: { kind: "windowFull" },
      appRestarted: { kind: "appRestarted" },
      userStopped: { kind: "userStopped" },
      checkCommand: { kind: "checkCommand", command: "npm test", output: "FAIL" },
      checkMissing: { kind: "checkMissing", missing: "the test" },
      noResult: { kind: "noResult" },
    };
    // How each kind leaves the step: failed, or back to pending with a note.
    const statusOf = (kind: string): PlanStep["status"] => (kind === "userStopped" || kind === "appRestarted" || kind === "modelError" || kind === "windowFull" ? "pending" : "failed");
    const done: PlanStep = { id: "s1", text: "a", status: "done" };
    const stoppedStep = (stopped: unknown, status: PlanStep["status"] = "failed"): PlanStep => ({ id: "s2", text: "b", status, note: "Stopped", ...(stopped === undefined ? {} : { stopped }) }) as PlanStep;
    // The step's "Do step 2" and a round of its work that is kept.
    const kept: ChatMessage[] = [
      { role: "user", content: "Do step 1 of 2: a", planStep: "s1", opensStep: true },
      { role: "assistant", content: "Done.", planStep: "s1" },
      { role: "user", content: "Do step 2 of 2: b", planStep: "s2", opensStep: true },
      { role: "assistant", content: "", toolCalls: [{ id: "r1", name: "read_file", arguments: "{}" }], planStep: "s2" },
      { role: "tool", toolCallId: "r1", content: "text", planStep: "s2" },
    ];
    // Only a round that ended on reasoning (never sent) after the "Do step 2".
    const nothingKept: ChatMessage[] = [...kept.slice(0, 3), { role: "assistant", content: "", reasoning: "…", endedEmpty: true, planStep: "s2" }];
    const at = (stopped: unknown, messages: ChatMessage[], status?: PlanStep["status"]) => ({ plan: [done, stoppedStep(stopped, status)], messages });
    const other = record({ owner: owner({ serverId: "other" }) });

    it("is offered for each kind, with Rerun step next to it", () => {
      for (const kind of STEP_STOP_KINDS) {
        const got = actions(at(stops[kind], kept, statusOf(kind)), null);
        expect(got, kind).toContain("continue");
        expect(got, kind).toContain("rerunStep");
        expect(got.includes("markStepDone"), kind).toBe(statusOf(kind) === "failed");
      }
    });

    it("is absent with no recorded kind (older chats) or an unknown kind: Rerun step instead", () => {
      for (const status of ["failed", "pending"] as PlanStep["status"][]) {
        for (const stopped of [undefined, { kind: "somethingNew" }, { kind: "modelError" }]) {
          const got = actions(at(stopped, kept, status), null);
          expect(got).not.toContain("continue");
          expect(got).not.toContain("run");
          expect(got).toContain("rerunStep");
        }
      }
    });

    it("is absent when nothing is kept after the step's latest Do step message, or its start isn't marked", () => {
      for (const kind of STEP_STOP_KINDS) {
        expect(actions(at(stops[kind], nothingKept, statusOf(kind)), null), kind).not.toContain("continue");
        expect(actions(at(stops[kind], nothingKept, statusOf(kind)), null), kind).toContain("rerunStep");
      }
      const unmarked = kept.map(({ opensStep: _o, ...m }) => m);
      expect(actions(at(stops.userStopped, unmarked, "pending"), null)).not.toContain("continue");
      expect(actions({ plan: [done, stoppedStep(stops.userStopped, "pending")] }, null)).not.toContain("continue"); // no messages at all
    });

    it("is absent when another server holds the run or the owner is unknown", () => {
      for (const kind of STEP_STOP_KINDS) {
        const s = at(stops[kind], kept, statusOf(kind));
        expect(actions(s, other)).toEqual(["takeOver"]);
        expect(actions(s, { startedAt: 1 })).toEqual([]);
        expect(actions(s, "garbage")).toEqual([]);
      }
    });

    // A full window: Continue picks the step up (summarizing it first if it
    // still doesn't fit), so it is offered like any other kind; Rerun step stays
    // next to it, the only way to start the step over.
    describe("a step whose window filled", () => {
      const full = (note: string, messages: ChatMessage[] = kept) => ({
        plan: [done, { id: "s2", text: "b", status: "pending", note, stopped: { kind: "windowFull" } } as PlanStep],
        messages,
      });
      const note = "Your last attempt stopped because it filled the model's context window.";
      // A summary written on an earlier Continue, then the step filled the window again.
      const summarized: ChatMessage[] = [
        ...kept,
        { role: "user", content: "Write a summary of the step so far.", planStep: "s2" },
        { role: "assistant", content: "The summary.", planStep: "s2" },
        { role: "user", content: note, planStep: "s2" },
        { role: "assistant", content: "", toolCalls: [{ id: "r2", name: "read_file", arguments: "{}" }], planStep: "s2" },
        { role: "tool", toolCallId: "r2", content: "more", planStep: "s2" },
      ];

      it("gets Continue and Rerun step, and no Mark done", () => {
        expect(actions(full(note), null)).toEqual(["approve", "continue", "discard", "edit", "rerunStep", "resend", "send"]);
      });

      it("keeps Continue after a summary that failed, and after one that worked and filled up again", () => {
        expect(actions(full(`${note} The summary failed: server refused.`), null)).toContain("continue");
        expect(actions(full(note, summarized), null)).toContain("continue");
      });

      it("has no Continue when none of its work was kept: Rerun step only", () => {
        const got = actions(full(note, nothingKept), null);
        expect(got).not.toContain("continue");
        expect(got).not.toContain("run");
        expect(got).toContain("rerunStep");
      });

      it("only Take over when another server owns the run; nothing when the owner is unknown", () => {
        for (const s of [full(note), full(note, summarized)]) {
          expect(actions(s, other)).toEqual(["takeOver"]);
          expect(actions(s, { startedAt: 1 })).toEqual([]); // no owner
          expect(actions(s, { startedAt: 1, owner: { pid: "x" } })).toEqual([]);
          expect(actions(s, "garbage")).toEqual([]);
        }
      });
    });

    it("going on to the next pending step after a done one keeps Continue, with no Rerun step", () => {
      const next = { plan: [done, { id: "s2", text: "b", status: "pending" } as PlanStep], messages: kept.slice(0, 2) };
      expect(actions(next, null)).toContain("continue");
      expect(actions(next, null)).not.toContain("rerunStep");
    });
  });

  it("a finished plan can be cloned only when no run is active", () => {
    expect(actions(session("done", "done"), null)).toEqual(["approve", "clone", "resend", "send"]);
    expect(actions(session("done", "done"), record({ kind: "turn" }))).toEqual(["approve", "resend", "send"]);
  });
});
