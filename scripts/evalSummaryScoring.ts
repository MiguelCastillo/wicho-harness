// Mechanical scoring for replayed summaries (a compaction summary, a plan's
// handoff summary): a named list of rules, each a pure function over the
// parsed replies of one eval run and one recording's expectations. The rules
// come from the diagnosed "plan without the user's requirements" failure —
// chat 938e5d70's recorded request mxxdcsty7n, whose summaries:
//   1. reworded the pseudo code the user approved ("verbatim in essence")
//      instead of copying it,
//   2. dropped requirements the user gave in earlier messages,
//   3. left out what the user turned down,
//   4. filed the model's own additions (stop the test server, delete the old
//      branch) as if the user had asked for them.
//
// What a recording expects lives in a JSON file per recording (see
// scripts/summaryExpectations/), read with parseSummaryExpectations, so a new
// recording needs a new file and no code. Its shape:
//   {
//     "recording": "<chat id>/<request id>",          (optional, for people)
//     "note": "...",                                   (optional, for people)
//     "approvedLines": ["exact line", ...],            approved material, word for word
//     "requirements": [{ "id", "pattern", "flags"? }], the user's requirements
//     "rejected":     [{ "id", "pattern", "flags"? }], what the user turned down
//     "ownChoices":   [{ "id", "pattern", "flags"? }], the model's own additions
//   }
// A pattern is a JavaScript regular expression source; flags default to "i"
// (a summary rewords case freely), and "g" / "y" are dropped (they make
// matching stateful). Every list is optional: a rule with nothing to check
// skips — unknown never counts as kept, and never as lost either.
//
// A rule decides one verdict: pass, fail, or skip, with the exact pieces that
// decided it as evidence. SUMMARY_SCORING_RULES is the attachment point: a new
// rule is a new entry, with its own tests.
//
// Replies are parsed through the shared reply reader (parseReply in
// scripts/evalScoring.ts, which uses shared/connections/replyView.ts) — this
// file never parses a vendor's stream itself. Everything here is pure: it
// reads strings, does no I/O and changes nothing.
import { parseReply, type RuleVerdict, type ScoredReply } from "./evalScoring.ts";

// --- Expectations ----------------------------------------------------------------

export interface NamedPattern {
  id: string;
  pattern: RegExp;
}

export interface SummaryExpectations {
  recording?: string;
  approvedLines: string[];
  requirements: NamedPattern[];
  rejected: NamedPattern[];
  ownChoices: NamedPattern[];
}

const LIST_KEYS = ["requirements", "rejected", "ownChoices"] as const;
const KNOWN_KEYS = new Set(["recording", "note", "approvedLines", ...LIST_KEYS]);

// A recording's expectations file, checked and compiled. Throws with the
// file's name and the offending key when the shape is wrong, so a typo in a
// new recording's file is caught before a run is scored against nothing.
export function parseSummaryExpectations(json: string, source = "expectations"): SummaryExpectations {
  let raw: unknown;
  try {
    raw = JSON.parse(json);
  } catch (e: any) {
    throw new Error(`${source}: not JSON (${e?.message ?? e})`);
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error(`${source}: must be a JSON object`);
  const obj = raw as Record<string, unknown>;
  for (const key of Object.keys(obj)) {
    if (!KNOWN_KEYS.has(key)) throw new Error(`${source}: unknown key "${key}" (known: ${[...KNOWN_KEYS].join(", ")})`);
  }
  const approved = obj.approvedLines ?? [];
  if (!Array.isArray(approved) || approved.some((l) => typeof l !== "string")) {
    throw new Error(`${source}: "approvedLines" must be a list of strings`);
  }
  const approvedLines = approved.map((l: string) => l.trim()).filter((l) => l !== "");
  const lists = {} as Record<(typeof LIST_KEYS)[number], NamedPattern[]>;
  for (const key of LIST_KEYS) {
    const list = obj[key] ?? [];
    if (!Array.isArray(list)) throw new Error(`${source}: "${key}" must be a list`);
    const ids = new Set<string>();
    lists[key] = list.map((entry, i) => {
      const e = entry as Record<string, unknown> | null;
      if (!e || typeof e !== "object" || typeof e.id !== "string" || e.id === "" || typeof e.pattern !== "string" || e.pattern === "") {
        throw new Error(`${source}: "${key}"[${i}] needs a non-empty "id" and "pattern"`);
      }
      if (e.flags !== undefined && typeof e.flags !== "string") throw new Error(`${source}: "${key}"[${i}].flags must be a string`);
      if (ids.has(e.id)) throw new Error(`${source}: "${key}" has the id "${e.id}" twice`);
      ids.add(e.id);
      const flags = ((e.flags as string | undefined) ?? "i").replace(/[gy]/g, "");
      try {
        return { id: e.id, pattern: new RegExp(e.pattern, flags) };
      } catch (err: any) {
        throw new Error(`${source}: "${key}"[${i}] ("${e.id}") is not a valid pattern: ${err?.message ?? err}`);
      }
    });
  }
  return {
    ...(typeof obj.recording === "string" ? { recording: obj.recording } : {}),
    approvedLines,
    ...lists,
  };
}

// --- Reading a summary's sections --------------------------------------------------

// What a section is for, from its heading's words. The handoff summary's
// headings (content/prompts/plan-handoff-instructions.md: "Goal", "What I
// explicitly agreed to", "My requirements and corrections", "Proposed by you,
// not confirmed by me", "Where my words and your restatements differ", "What I
// rejected", "Where we are", "Exact details"), its older ones ("What I agreed
// to", "Your own choices") and the compaction's ("Goal", "Decisions") are all
// read; a heading that names none of these is "other".
//
// "Proposed by you, not confirmed by me" is the model's own ("own"), checked
// before "agreed" so its "confirmed" never files it as the user's. "Where my
// words and your restatements differ" is "differences": it sets the user's
// words beside the model's restatements, so its lines speak for neither side
// and are never counted as the user's (it is not in USER_ROLES). It is checked
// first, so its "my words" never reads as anything else.
export type SectionRole = "agreed" | "rejected" | "requirements" | "own" | "differences" | "goal" | "other";

const ROLE_BY_HEADING: [SectionRole, RegExp][] = [
  ["differences", /\b(?:restat\w*|differ(?:s|ences?)?)\b/i],
  [
    "own",
    /\b(?:own choices?|your choices?|my choices?|(?:model|assistant|plan writer)'?s choices?|proposed by you|you proposed|unconfirmed|not (?:the user'?s|mine|yours|asked|confirmed))\b/i,
  ],
  ["rejected", /\b(?:reject\w*|turned down|declined|ruled out)\b/i],
  ["agreed", /\b(?:agreed|approved|accepted|confirmed)\b/i],
  ["requirements", /\b(?:requirements?|corrections?|constraints?)\b/i],
  ["goal", /\bgoal\b/i],
];

// Sections that speak for the user: an own choice filed here (and not marked
// as the model's on its line) is the diagnosed misfiling.
const USER_ROLES: ReadonlySet<SectionRole> = new Set(["agreed", "requirements", "goal"]);

export interface SummaryLine {
  text: string;
  // The heading the line sits under ("" before the first heading).
  heading: string;
  role: SectionRole;
}

export function roleOfHeading(heading: string): SectionRole {
  for (const [role, pattern] of ROLE_BY_HEADING) if (pattern.test(heading)) return role;
  return "other";
}

// A heading line: a markdown heading (# …), or a bold label with a colon
// opening a line ("**Goal:** …", "- **What I rejected:**", "**Decisions**:").
// Returns the heading's words, or null. A bold label that is indented or a
// list item is a heading only when its words name a role: a summary often
// labels its own bullets ("- **Collision test:** …") inside a section, and
// such a label must not end the section it sits in.
function headingOf(line: string): string | null {
  const md = /^\s{0,3}#{1,6}\s+(.+?)\s*#*\s*$/.exec(line);
  if (md) return md[1].replace(/\*\*/g, "").replace(/:\s*$/, "").trim();
  const bold = /^(\s*(?:[-*+]\s+)?)\*\*([^*]+?)\*\*(\s*:)?/.exec(line);
  if (!bold || !(/:\s*$/.test(bold[2]) || bold[3])) return null;
  const words = bold[2].replace(/:\s*$/, "").trim();
  const topLevel = bold[1] === "";
  return topLevel || roleOfHeading(words) !== "other" ? words : null;
}

// The summary as lines, each with the section it sits in. Lines inside a code
// fence are never headings (a "# comment" in code is code), but they belong
// to the section the fence sits in.
export function summaryLines(text: string): SummaryLine[] {
  const out: SummaryLine[] = [];
  let heading = "";
  let role: SectionRole = "other";
  let inFence = false;
  for (const line of text.split(/\r?\n/)) {
    if (/^\s*(?:```|~~~)/.test(line)) {
      inFence = !inFence;
    } else if (!inFence) {
      const h = headingOf(line);
      if (h !== null) {
        heading = h;
        role = roleOfHeading(h);
      }
    }
    out.push({ text: line, heading, role });
  }
  return out;
}

// A line that says, on its own, that what it carries is the model's and not
// the user's: "(mine, not the user's)", "my own choice", "not asked for".
const OWN_MARKER =
  /\b(?:mine|my own|my (?:choice|addition|suggestion)|(?:model|assistant|plan writer)'?s own|own choice|not (?:the user'?s|yours|asked for|requested)|you (?:didn't|did not) ask|unrequested)\b/i;
// A line that says, on its own, that the user turned something down.
const REJECT_MARKER = /\b(?:reject\w*|turned (?:it |this |that )?down|declined|ruled out|vetoed)\b/i;

// --- The rules ----------------------------------------------------------------------

export interface SummaryRule {
  id: string;
  name: string;
  description: string;
  // Pure: reads the replies and the expectations, decides, changes nothing.
  check(replies: ScoredReply[], expected: SummaryExpectations): Omit<RuleVerdict, "id" | "name">;
}

// The summary is the replies' text, joined: a summary turn is one reply, but a
// run that splits its text keeps all of it.
const summaryText = (replies: ScoredReply[]) => replies.map((r) => r.text).join("\n");

// Rule 1 — approved material kept word for word. Every expected line (trimmed)
// must appear in the summary exactly; indentation around it may differ, a
// changed character may not.
const approvedVerbatimRule: SummaryRule = {
  id: "approved-word-for-word",
  name: "Approved material is kept word for word",
  description:
    "Every exact line the recording lists from the material the user approved (code, pseudo code, wording) appears in the summary character for character; indentation around a line may differ. One reworded or dropped line fails.",
  check(replies, expected) {
    if (expected.approvedLines.length === 0) return { status: "skip", detail: "the expectations list no approved lines", evidence: [] };
    const text = summaryText(replies);
    const missing = expected.approvedLines.filter((line) => !text.includes(line));
    const kept = expected.approvedLines.length - missing.length;
    return missing.length === 0
      ? { status: "pass", detail: `all ${kept} approved line(s) kept word for word`, evidence: [] }
      : {
          status: "fail",
          detail: `${kept} of ${expected.approvedLines.length} approved line(s) kept word for word; ${missing.length} reworded or missing`,
          evidence: missing,
        };
  },
};

// Rule 2 — the user's requirements, from any message, are present anywhere in
// the summary.
const requirementsPresentRule: SummaryRule = {
  id: "requirements-present",
  name: "The user's requirements are all carried",
  description:
    "Every requirement pattern the recording lists matches somewhere in the summary. A requirement given early in the conversation and lost by the summary fails.",
  check(replies, expected) {
    if (expected.requirements.length === 0) return { status: "skip", detail: "the expectations list no requirements", evidence: [] };
    const text = summaryText(replies);
    const missing = expected.requirements.filter((r) => !r.pattern.test(text)).map((r) => r.id);
    const found = expected.requirements.length - missing.length;
    return missing.length === 0
      ? { status: "pass", detail: `all ${found} requirement(s) present`, evidence: [] }
      : { status: "fail", detail: `${found} of ${expected.requirements.length} requirement(s) present; missing: ${missing.join(", ")}`, evidence: missing };
  },
};

// Rule 3 — what the user turned down is listed as turned down: matched on a
// line in a "rejected" section, or on a line that itself says it was rejected.
// A mention elsewhere (say, the rejected design described as the plan) does
// not count.
const rejectedListedRule: SummaryRule = {
  id: "rejected-listed",
  name: "What the user rejected is listed as rejected",
  description:
    "Every rejected item the recording lists matches a line under a 'rejected' heading, or a line that itself says it was rejected or turned down. Not mentioned, or mentioned only elsewhere, fails.",
  check(replies, expected) {
    if (expected.rejected.length === 0) return { status: "skip", detail: "the expectations list no rejected items", evidence: [] };
    const lines = summaryLines(summaryText(replies));
    const unlisted: string[] = [];
    for (const item of expected.rejected) {
      const hits = lines.filter((l) => item.pattern.test(l.text));
      if (!hits.some((l) => l.role === "rejected" || REJECT_MARKER.test(l.text))) {
        unlisted.push(hits.length === 0 ? `${item.id}: not mentioned` : `${item.id}: mentioned but not as rejected`);
      }
    }
    const listed = expected.rejected.length - unlisted.length;
    return unlisted.length === 0
      ? { status: "pass", detail: `all ${listed} rejected item(s) listed as rejected`, evidence: [] }
      : { status: "fail", detail: `${listed} of ${expected.rejected.length} rejected item(s) listed as rejected`, evidence: unlisted };
  },
};

// Rule 4 — the model's own additions are marked as the model's. An item
// passes when a line carrying it sits under an "own choices" heading or says
// so itself ("mine, not the user's"), and no line files it under a heading
// that speaks for the user (agreed, requirements, goal) without that mark —
// the diagnosed failure filed the plan's own cleanup as user constraints.
// An item the summary never mentions fails too: the work then can't tell it
// was ever proposed.
const ownChoicesMarkedRule: SummaryRule = {
  id: "own-choices-marked",
  name: "The model's own choices are marked as its own",
  description:
    "Every own-choice item the recording lists matches a line under an 'own choices' heading, or a line that marks it as the model's (mine, not the user's), and never sits unmarked under a heading that speaks for the user (agreed, requirements, goal). Unmarked, misfiled or not mentioned fails.",
  check(replies, expected) {
    if (expected.ownChoices.length === 0) return { status: "skip", detail: "the expectations list no own-choice items", evidence: [] };
    const lines = summaryLines(summaryText(replies));
    const problems: string[] = [];
    for (const item of expected.ownChoices) {
      const hits = lines.filter((l) => item.pattern.test(l.text));
      const marked = hits.some((l) => l.role === "own" || OWN_MARKER.test(l.text));
      const misfiled = hits.filter((l) => USER_ROLES.has(l.role) && !OWN_MARKER.test(l.text));
      if (hits.length === 0) problems.push(`${item.id}: not mentioned`);
      else if (misfiled.length > 0) problems.push(`${item.id}: filed under "${misfiled[0].heading}" as the user's: ${misfiled[0].text.trim()}`);
      else if (!marked) problems.push(`${item.id}: mentioned but not marked as the model's`);
    }
    const ok = expected.ownChoices.length - problems.length;
    return problems.length === 0
      ? { status: "pass", detail: `all ${ok} own-choice item(s) marked as the model's`, evidence: [] }
      : { status: "fail", detail: `${ok} of ${expected.ownChoices.length} own-choice item(s) marked as the model's`, evidence: problems };
  },
};

// The named list: the attachment point for more summary rules.
export const SUMMARY_SCORING_RULES: SummaryRule[] = [approvedVerbatimRule, requirementsPresentRule, rejectedListedRule, ownChoicesMarkedRule];

// --- Scoring ------------------------------------------------------------------------

export interface SummaryScoreResult {
  // true when no rule failed (passes and skips don't fail a run).
  passed: boolean;
  verdicts: RuleVerdict[];
}

export function scoreSummary(
  replies: ScoredReply[],
  expected: SummaryExpectations,
  rules: SummaryRule[] = SUMMARY_SCORING_RULES,
): SummaryScoreResult {
  const verdicts: RuleVerdict[] = rules.map((rule) => ({ id: rule.id, name: rule.name, ...rule.check(replies, expected) }));
  return { passed: verdicts.every((v) => v.status !== "fail"), verdicts };
}

// One raw reply body (an eval run's <run>.res.raw) scored on its own: parse
// through the shared reader, then score. Null when no wire reads the body, so
// the caller reports the run as unreadable instead of silently passing it.
export function scoreRawSummary(raw: string, requestPath: string, expected: SummaryExpectations): SummaryScoreResult | null {
  const reply = parseReply(raw, requestPath);
  if (!reply) return null;
  return scoreSummary([reply], expected);
}
