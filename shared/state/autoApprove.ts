// No React in this file, so the page and the server share it.
//
// "Approve for this session": the user ticks a box on an approval prompt and
// the same kind of approval is then given without asking again, for the rest
// of that session. The flags live in the session (Session.autoApprove), so a
// reload keeps them and a new session starts without any.
//
//  - changes:  every file change (create, overwrite, edit) is approved.
//  - commands: every command is approved, git or not. It runs as the user.
//
// A command that carries a dangerous mark (shared/types/tools.ts, `dangerous`)
// is never approved this way: it always asks. The server sets the mark from
// the project's permissions rules — a command matching an ask rule — so a
// switch never waves through an action a rule says to ask about. A mark that
// arrives from elsewhere only ever causes a question, never an approval: the
// safe direction.
//
// These switches are checked only after the project's permissions rules
// (backend/sessions/permissions.ts): a rule that denies is refused whatever
// the switches say — a switch never waves through a denied action — and a
// rule that allows resolves without asking.
//
// Removing a worktree is never approved this way, and neither is a change to
// the user's standing rules (the rules file in the data folder). What the tools check before
// they ask (the paths a chat may reach, settings.json and the keys being off
// limits) is unchanged: this only skips the question.

import { DATA_NAME_PATTERN } from "../lib/dataNames.ts";
import type { Approval, AutoApprove, AutoKind } from "../types/index.ts";

// The standing rules file, in the data folder under its new or its old name.
const RULES_FILE_PATH = new RegExp(String.raw`[\\/]${DATA_NAME_PATTERN}[\\/]rules\.md$`);

export type { AutoApprove, AutoKind };

export const AUTO_KINDS = ["changes", "commands"] as const;

// Whether this session's flags approve `approval` without asking.
export function autoApproves(flags: AutoApprove | undefined, approval: Approval): boolean {
  if (!flags) return false;
  // The user's standing rules are never approved for them: they govern every later reply.
  if (approval.type === "change") return flags.changes === true && !RULES_FILE_PATH.test(approval.path);
  // A command that matches an ask rule always asks (the server sets `dangerous`).
  if (approval.type === "command") return flags.commands === true && !approval.dangerous?.length;
  return false;
}

// The flags after setting or clearing `kind`; a clean result has no keys.
export function withAuto(flags: AutoApprove | undefined, kind: AutoKind, on: boolean): AutoApprove {
  const next = { ...flags };
  if (on) next[kind] = true;
  else delete next[kind];
  return next;
}
