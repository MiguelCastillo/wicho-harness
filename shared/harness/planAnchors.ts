// Plan positions after the message list was cut (Resend, Edit last, any other
// cut). A plan, an archived plan and a thread note each remember where they
// show: the id of the update_plan call that wrote them, or "at:N" (after the
// chat's first N messages). When the cut removes that turn, the position points
// at nothing and the page draws the card at the very end. This repairs it.
// Pure: no React, no network. Only moves or drops plan records; never touches
// messages.
//
// - A plan that never ran (it has steps, all pending) whose turn is gone is
//   dropped, with everything that belongs to it.
// - Anything else with a missing position (a plan that ran, an archived plan,
//   a thread note) is kept and pinned to "at:<messages.length>", just below
//   the last remaining message. An "at:N" with N above the message count is
//   clamped the same way.
// - A null position is not missing (the page draws that card at the end on
//   purpose) and stays as it is.
import type { ChatMessage, Session } from "../types/index.ts";

// True when the position points at a turn that is not in the messages.
function isMissing(anchor: string | null | undefined, messages: ChatMessage[]): boolean {
  if (anchor === null || anchor === undefined) return false;
  if (anchor.startsWith("at:")) return !(Number(anchor.slice(3)) <= messages.length);
  return !messages.some((m) => m.toolCalls?.some((c) => c.id === anchor));
}

// The session with its plan positions repaired. The same object (not a copy)
// when every position is fine, so a caller can tell nothing changed and skip
// saving. The input is never changed.
export function repairPlanAnchors(session: Session): Session {
  const messages = session.messages ?? [];
  const pin = `at:${messages.length}`;
  let out = session;

  if (isMissing(session.planAnchor, messages)) {
    const steps = session.plan;
    const unrun = !!steps && steps.every((s) => s.status === "pending");
    out = unrun
      ? { ...out, plan: null, planAnchor: null, planContext: null, planSummary: null, planId: null, planProposal: null }
      : { ...out, planAnchor: pin };
  }

  const past = session.pastPlans;
  if (past?.some((p) => isMissing(p.anchor, messages))) {
    out = { ...out, pastPlans: past.map((p) => (isMissing(p.anchor, messages) ? { ...p, anchor: pin } : p)) };
  }

  const threads = session.threads;
  if (threads?.some((t) => isMissing(t.anchor, messages))) {
    out = { ...out, threads: threads.map((t) => (isMissing(t.anchor, messages) ? { ...t, anchor: pin } : t)) };
  }

  return out;
}
