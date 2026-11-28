// Which pickers in the chat's toolbar show a refusal's field problems (see
// FieldProblem in shared/api.ts). The page keeps the problems of the last refusal
// of the open chat (a create, a run or a message) and marks the picker for each
// field it knows; a field it has no picker for is kept but marks nothing, so a
// later server check can send new fields without breaking this page.
//
// Pure: each function returns a new state and leaves the one it was given alone.

import type { FieldProblem } from "../../shared/api";

// The fields that have a picker today. A new picker adds its field here.
export const PICKER_FIELDS = ["connectorId", "model"] as const;
export type PickerField = (typeof PICKER_FIELDS)[number];

export type FieldMarks = {
  // The chat the problems belong to; null when nothing is marked.
  sessionId: string | null;
  problems: FieldProblem[];
};

export const noFieldMarks: FieldMarks = { sessionId: null, problems: [] };

// A refusal for `sessionId`: its problems replace the ones kept, since only the
// last refusal counts. A refusal for a chat that isn't open (it came late,
// after another chat was opened) changes nothing.
export function recordRefusal(state: FieldMarks, sessionId: string, openId: string | null, problems: FieldProblem[]): FieldMarks {
  if (sessionId !== openId) return state;
  if (problems.length === 0 && state.problems.length === 0) return state;
  return { sessionId, problems };
}

// The user chose a value for `field`: its mark goes, the others stay.
export function clearField(state: FieldMarks, field: string): FieldMarks {
  if (!state.problems.some((p) => p.field === field)) return state;
  const problems = state.problems.filter((p) => p.field !== field);
  return problems.length ? { ...state, problems } : noFieldMarks;
}

// What each picker of the open chat shows: the message for its field (several
// problems for one field are joined). Problems kept for another chat, and
// fields with no picker, mark nothing.
export function pickerMarks(state: FieldMarks, openId: string | null): Partial<Record<PickerField, string>> {
  if (state.sessionId === null || state.sessionId !== openId) return {};
  const marks: Partial<Record<PickerField, string>> = {};
  for (const p of state.problems) {
    if (!(PICKER_FIELDS as readonly string[]).includes(p.field)) continue;
    const field = p.field as PickerField;
    marks[field] = marks[field] ? `${marks[field]} ${p.message}` : p.message;
  }
  return marks;
}
