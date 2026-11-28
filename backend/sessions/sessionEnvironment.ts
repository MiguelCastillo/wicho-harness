// The session environment: what a chat needs to start and keeps for its whole
// life. The server owns it; once set it is constant, and only an explicit user
// choice changes it (see AGENTS.md). This is the single list of its items: a
// new item is one more entry here, and later code and tests loop over it.

// The parts of a saved session the environment reads.
export interface EnvironmentSource {
  connectorId?: unknown;
  model?: unknown;
  workingDir?: unknown;
  attachments?: unknown;
  autoApprove?: unknown;
  persona?: unknown;
}

export interface EnvironmentItem {
  // The field's name in session.json.
  key: keyof EnvironmentSource;
  // Reads the stored value; undefined when the session has none.
  read: (s: EnvironmentSource) => unknown;
  // What the item is called in a message to the user.
  label: string;
  // Checks a value the user chose and returns what to store, or undefined if
  // it is not a valid value. Missing: the user can't change it after the chat
  // has started (the persona).
  choose?: (v: unknown) => unknown;
  // True: once the chat exists on disk a save never changes it, started or not;
  // only its own command does (approvals have one).
  commandOnly?: boolean;
}

const text = (v: unknown): string | undefined => (typeof v === "string" && v ? v : undefined);

export const ENVIRONMENT_ITEMS: readonly EnvironmentItem[] = [
  { key: "connectorId", label: "connection", read: (s) => text(s.connectorId), choose: text },
  { key: "model", label: "model", read: (s) => text(s.model), choose: text },
  // null is a real value (no working folder), so it is kept; only a missing field is undefined.
  { key: "workingDir", label: "working folder", read: (s) => (s.workingDir === null ? null : text(s.workingDir)), choose: (v) => (v === null ? null : text(v)) },
  {
    key: "attachments",
    label: "attached folders",
    read: (s) => (Array.isArray(s.attachments) ? s.attachments : undefined),
    choose: (v) => (Array.isArray(v) && v.every((a) => a && typeof a === "object" && text((a as { path?: unknown }).path)) ? v : undefined),
  },
  {
    key: "autoApprove",
    label: "approvals",
    commandOnly: true,
    read: (s) => (s.autoApprove && typeof s.autoApprove === "object" ? s.autoApprove : undefined),
    choose: (v) => (v && typeof v === "object" && !Array.isArray(v) && Object.values(v).every((x) => typeof x === "boolean") ? v : undefined),
  },
  { key: "persona", label: "persona", read: (s) => text(s.persona) },
];

export const ENVIRONMENT_KEYS: readonly string[] = ENVIRONMENT_ITEMS.map((i) => i.key);

// A chat has started once it has messages or a prompt folder (the same test as
// the persona's: see personaIsFixed in shared/state/persona.ts).
export const hasStarted = (s: { messages?: unknown[]; promptDir?: unknown }): boolean =>
  (s.messages?.length ?? 0) > 0 || s.promptDir !== undefined;

// What a save does with the environment: it keeps every stored item and
// ignores what the page sent. A save never creates a chat (that is the create
// step's, see environmentForCreate), so there is always a stored chat, and only
// the user's explicit choice (POST /<id>/environment) changes an item. A stale
// or default value never changes it; a missing stored item stays missing. The
// persona is left out: personaToSave already decides it.
export function environmentForSave(old: EnvironmentSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const item of ENVIRONMENT_ITEMS) {
    if (item.key === "persona") continue;
    const value = item.read(old);
    if (value !== undefined) out[item.key] = value;
  }
  return out;
}

// A save that tries to clear an item every chat must have (the connection or
// the model, sent as null or empty text) is refused before anything is written.
// Answers the plain refusal with one "missing" entry per cleared field, or
// undefined when the body is fine. A body that leaves the field out is fine:
// the stored value is kept.
const REQUIRED_ITEMS: readonly FieldName[] = ["connectorId", "model"];

export function saveClearsRequired(sent: EnvironmentSource): { error: string; fields: FieldProblem[] } | undefined {
  const labels: string[] = [];
  const fields: FieldProblem[] = [];
  for (const key of REQUIRED_ITEMS) {
    if (!(key in sent)) continue;
    const v = sent[key];
    if (v === null || v === "") {
      const label = ENVIRONMENT_ITEMS.find((i) => i.key === key)!.label;
      labels.push(label);
      fields.push({ field: key, problem: "missing", message: `A save can't clear the ${label}. Choose another ${label}.` });
    }
  }
  if (fields.length === 0) return undefined;
  const named = labels.join(" or ");
  return {
    error: `A save can't clear a chat's ${named}, so nothing was saved. Choose another ${labels.join(" and ")} instead; the chat keeps the one it has.`,
    fields,
  };
}

// What a brand-new chat starts with, picked once by the server when the chat is
// created: the connection last used (the newest chat's, if that connection
// still exists; else the first one), that connection's default model (none if
// it has none), and the default persona. Approvals and folders are not set here.
// `recent` is the saved sessions, newest first.
export function newChatEnvironment(input: {
  connectors: { id: string; defaultModel?: string }[];
  recent: EnvironmentSource[];
  persona?: string;
}): Record<string, unknown> {
  const used = input.recent.map((s) => text(s.connectorId)).find((id) => id && input.connectors.some((c) => c.id === id));
  const connector = input.connectors.find((c) => c.id === used) ?? input.connectors[0];
  const out: Record<string, unknown> = {};
  if (connector) out.connectorId = connector.id;
  if (connector?.defaultModel) out.model = connector.defaultModel;
  if (input.persona) out.persona = input.persona;
  return out;
}

// The one check every way of creating a chat goes through (a draft's first
// Send, a child chat for a plan): a chat needs a connection that is in Settings
// and a model, or it isn't created. The folder, attached folders and persona
// are taken when valid and left out otherwise; approvals are never set here
// (they have their own command). Answers the environment to store, or a plain
// refusal that says nothing was created.
// `fields` lists every field that was wrong (the connection and the model are
// checked apart, so both come back together), for the page to mark the pickers
// and for a caller that words its own refusal (a plan moving to a thread says
// the plan wasn't moved, not that a chat wasn't). `error` is one plain sentence
// built from the same list.

// One field a refusal found wrong. The named fields and problems are the ones
// sent today; a reader must ignore a field or problem name it doesn't know, so
// later checks (the folder, the persona) can add entries without breaking it.
export type FieldName = "connectorId" | "model";
export type ProblemName = "missing" | "unknown";
export interface FieldProblem {
  field: FieldName | (string & {});
  problem: ProblemName | (string & {});
  // A short plain sentence about this field alone, fit to show beside its picker.
  message: string;
}

export type CreateCheck =
  | { ok: true; environment: Record<string, unknown> }
  | { ok: false; error: string; fields: FieldProblem[] };

export const CREATE_ITEMS: readonly (keyof EnvironmentSource)[] = ["connectorId", "model", "workingDir", "attachments", "persona"];

// What each problem says: `clause` goes into the joined refusal, `fix` into its
// "Choose ..." part, and the field's own message is both as one sentence.
interface Wording {
  clause: string;
  fix: string;
}

function problemWording(p: { field: string; problem: string }, sent: EnvironmentSource): Wording {
  if (p.field === "connectorId" && p.problem === "unknown")
    return { clause: `the connection "${text(sent.connectorId)}" isn't in Settings`, fix: "another connection" };
  if (p.field === "connectorId") return { clause: "no connection was chosen", fix: "a connection" };
  return { clause: "no model was chosen", fix: "a model" };
}

const capital = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

// What is wrong with the connection and the model, each checked apart. With
// `connectors` given, a connection not in that list is "unknown"; without it,
// only a missing one counts (a run that checks the list itself later).
function findRequired(sent: EnvironmentSource, connectors?: readonly { id: string }[]): { field: FieldName; problem: ProblemName }[] {
  const found: { field: FieldName; problem: ProblemName }[] = [];
  const connectorId = text(sent.connectorId);
  if (!connectorId) found.push({ field: "connectorId", problem: "missing" });
  else if (connectors && !connectors.some((c) => c.id === connectorId)) found.push({ field: "connectorId", problem: "unknown" });
  if (!text(sent.model)) found.push({ field: "model", problem: "missing" });
  return found;
}

const fieldMessage = (w: Wording) => `${capital(w.clause)}. Choose ${w.fix}.`;

// The field problems of a stored or sent environment, for a refusal that words
// its own sentence (a run with no stored model, a plan not moved to a thread).
export function requiredProblems(sent: EnvironmentSource, connectors?: readonly { id: string }[]): FieldProblem[] {
  return findRequired(sent, connectors).map((p) => ({ ...p, message: fieldMessage(problemWording(p, sent)) }));
}

export function environmentForCreate(sent: EnvironmentSource, connectors: readonly { id: string }[]): CreateCheck {
  const found = findRequired(sent, connectors);
  if (found.length > 0) {
    const worded = found.map((p) => ({ ...p, ...problemWording(p, sent) }));
    const fields: FieldProblem[] = worded.map((w) => ({ field: w.field, problem: w.problem, message: fieldMessage(w) }));
    const error = `${capital(worded.map((w) => w.clause).join(" and "))}, so the chat wasn't created. Choose ${worded.map((w) => w.fix).join(" and ")} and send again.`;
    return { ok: false, error, fields };
  }
  const environment: Record<string, unknown> = {};
  for (const item of ENVIRONMENT_ITEMS) {
    if (!CREATE_ITEMS.includes(item.key)) continue;
    const value = (item.choose ?? text)(sent[item.key]);
    if (value !== undefined) environment[item.key] = value;
  }
  return { ok: true, environment };
}

// The stored environment of a session: only the items it has.
export function environmentOf(s: EnvironmentSource): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const item of ENVIRONMENT_ITEMS) {
    const value = item.read(s);
    if (value !== undefined) out[item.key] = value;
  }
  return out;
}

// ---- What the log says about a change (see logEnvironment in sessions.ts) ----

export interface EnvironmentChange {
  item: string;
  // Only for the model, the connection and folder names; every other item is
  // named without values (approvals and persona never put their content in a log).
  from?: unknown;
  to?: unknown;
}

const base = (p: unknown) => (typeof p === "string" ? p.split(/[\\/]/).filter(Boolean).pop() ?? p : p);

function loggable(key: string, value: unknown): unknown {
  if (key === "model" || key === "connectorId") return typeof value === "string" ? value : undefined;
  if (key === "workingDir") return value === null ? null : base(value);
  if (key === "attachments") return Array.isArray(value) ? value.map((a) => base((a as { path?: unknown })?.path)) : undefined;
  return undefined;
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

// Items whose value in `next` differs from the one stored in `old`.
export function environmentChanges(old: EnvironmentSource | undefined, next: EnvironmentSource): EnvironmentChange[] {
  const out: EnvironmentChange[] = [];
  for (const item of ENVIRONMENT_ITEMS) {
    const to = item.read(next);
    if (to === undefined) continue;
    const from = old ? item.read(old) : undefined;
    if (same(from, to)) continue;
    const f = loggable(item.key, from);
    const t = loggable(item.key, to);
    out.push({ item: item.key, ...(f !== undefined ? { from: f } : {}), ...(t !== undefined ? { to: t } : {}) });
  }
  return out;
}
