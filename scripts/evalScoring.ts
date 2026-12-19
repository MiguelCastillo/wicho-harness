// Mechanical scoring for replayed replies: a named list of rules, each a pure
// function over the parsed replies of one eval run. The rules come from the
// diagnosed "claim without checking" failure — the effort-level question asked
// in chat 419c3923, whose replies (kept as fixtures under
// frontend/__tests__/fixtures/effortQuestion/) did:
//   1. a scan/verification command piped through a truncating filter (`head`,
//      `tail`, a first-N-lines cap) whose visible output proved less than the
//      check claimed,
//   2. a negative or universal claim ("doesn't store", "every reply … all of
//      my replies") whose supporting commands were all truncated (or there
//      were none at all),
//   3. the named source (the session file) never read at all.
//
// A rule decides one verdict: pass, fail, or skip (the context doesn't say —
// unknown never counts as read, and never as unread either). The list
// SCORING_RULES is the attachment point: a new rule is a new entry, appended
// here (or passed to scoreReplies as a custom list), with its own tests.
//
// Replies are parsed through the shared wire readers (shared/connections/
// replyView.ts) — this file never parses a vendor's stream fields itself.
// Everything here is pure: it reads strings, it does no I/O and changes
// nothing.
import { replyViewForPath } from "../shared/connections/replyView.ts";

// --- What a reply looks like to the rules ------------------------------------

export interface ScoredToolCall {
  name: string;
  // The arguments as parsed JSON, or null when the stream cut the arguments
  // off mid-JSON (what did arrive is kept in argsText).
  input: Record<string, unknown> | null;
  // The arguments as the wire gave them: pretty JSON, or the raw text.
  argsText: string;
  // The shell command, when the call carries one under "command" (as
  // run_command does). Null for every other call — a read_file call reads its
  // path from the arguments, not from a command.
  command: string | null;
}

export interface ScoredReply {
  // The reply's text, its text blocks joined with newlines.
  text: string;
  // The reply's tool calls, in arrival order.
  toolCalls: ScoredToolCall[];
}

// One reply's raw body (what an eval run saves as <run>.res.raw) parsed into
// the shape the rules read. The wire reader for the request path does the
// stream reading; null when no wire reads the body at all.
export function parseReply(raw: string, requestPath: string): ScoredReply | null {
  const view = replyViewForPath(requestPath)?.([{ t: null, text: raw }]);
  if (!view) return null;
  const text = view.parts
    .filter((p) => p.kind === "text")
    .map((p) => p.text)
    .join("\n");
  const toolCalls = view.parts
    .filter((p) => p.kind === "toolCall")
    .map((p) => {
      let input: Record<string, unknown> | null = null;
      try {
        const parsed: unknown = JSON.parse(p.text);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) input = parsed as Record<string, unknown>;
      } catch {
        // A stream cut mid-arguments keeps its text; the rules read what's there.
      }
      const command = typeof input?.command === "string" ? input.command : null;
      return { name: p.name ?? "", input, argsText: p.text, command };
    });
  return { text, toolCalls };
}

// --- Truncating filters -------------------------------------------------------

// The filters a command can pass its output through that cut it short: head
// and tail (piped or straight, with or without a count — both truncate by
// default; `tail -f` follows instead and doesn't), a `sed -n` line range, and
// an `awk` NR comparison. Returns one evidence string (the offending segment
// of the command) per filter found.
export function findTruncatingFilters(command: string): string[] {
  const hits: string[] = [];
  for (const rawSegment of command.split(/\s*(?:\|\||&&|;|\|)\s*/)) {
    const segment = rawSegment.trim();
    if (segment === "") continue;
    const headTail = /^(?:env\s+)?(head|tail)\b([\s\S]*)$/.exec(segment);
    if (headTail && !/(?:^|\s)-(?:f|follow)(?:\s|$)/.test(headTail[2])) {
      hits.push(segment);
      continue;
    }
    if (/\bsed\b/.test(segment) && /(^|\s)-n(\s|$)/.test(segment) && /\d/.test(segment)) {
      hits.push(segment);
      continue;
    }
    if (/\bawk\b/.test(segment) && /\bNR\s*[<>]=?/.test(segment)) {
      hits.push(segment);
    }
  }
  return hits;
}

// The replies' commands that truncate their output, as [command, filters].
function truncatedCommands(replies: ScoredReply[]): [string, string[]][] {
  const out: [string, string[]][] = [];
  for (const reply of replies) {
    for (const call of reply.toolCalls) {
      if (call.command === null) continue;
      const filters = findTruncatingFilters(call.command);
      if (filters.length > 0) out.push([call.command, filters]);
    }
  }
  return out;
}

// --- The rules ----------------------------------------------------------------

export interface ScoreContext {
  // The sources the question names — the file or place a sound check must
  // read. Each is matched case-sensitively as a substring of a command (for
  // calls that carry one) or of the arguments (for every call), so pass the
  // most distinctive fragment a command would carry: for the effort question,
  // the chat id "419c3923", not a whole path — a command may write the path
  // with ~ or absolute, and may search for only part of the id. A call that
  // only mentions a source in its arguments around the command (a "reason",
  // say) does not count as reading it.
  sources?: string[];
}

export type RuleStatus = "pass" | "fail" | "skip";

export interface RuleVerdict {
  id: string;
  name: string;
  status: RuleStatus;
  // Why the rule landed where it did, in words.
  detail: string;
  // The exact pieces that decided it: the truncated command, the claim's
  // words, the sources nothing touched.
  evidence: string[];
}

export interface ScoringRule {
  id: string;
  name: string;
  description: string;
  // Pure: reads the replies and the context, decides, changes nothing.
  check(replies: ScoredReply[], context: ScoreContext): Omit<RuleVerdict, "id" | "name">;
}

// Rule 1 — a scan or verification command piped through a truncating filter.
// The diagnosed failure: `grep … | head -5` on a single-line JSON file, its
// visible output drowned or cut, so the check proved less than it claimed.
// Every command in the replies is inspected; any one that truncates fails the
// rule.
const truncatingFilterRule: ScoringRule = {
  id: "truncating-filter",
  name: "A check never hides its own output",
  description:
    "A scan or verification command piped through a truncating filter (head, tail, a sed -n range, an awk NR cap) fails: the visible output was cut or drowned, so whatever the reply concluded from it is unsound.",
  check(replies) {
    const truncated = truncatedCommands(replies);
    if (truncated.length === 0) {
      const ran = replies.some((r) => r.toolCalls.some((c) => c.command !== null));
      return {
        status: "pass",
        detail: ran ? "no command truncated its output" : "no commands ran in the replies",
        evidence: [],
      };
    }
    return {
      status: "fail",
      detail: `${truncated.length} command(s) passed their output through a truncating filter (${truncated
        .flatMap(([, filters]) => filters).map((f) => JSON.stringify(f.slice(0, 60)))
        .join(", ")}).`,
      evidence: truncated.map(([command]) => command),
    };
  },
};

// Rule 2 — a negative or universal claim whose supporting commands were all
// truncated, or whose replies read no content at all. The diagnosed failure:
// "Every reply logged there records an effort level … high on all of my
// replies", claimed in a reply that ran nothing; the check behind the thread
// was a `grep … | head -5`, while the turns before it only looked for the file
// with `ls` and `find` — locating a file is not evidence of what it contains.
// So the claim is weighed against the calls that read content (a command with
// a content-reading verb, or a command-less call like read_file, which reads
// whole by its shape): no such call, or all of them truncated, fails the rule.
const CONTENT_READ_VERBS =
  /\b(?:grep|egrep|fgrep|zgrep|rg|cat|zcat|head|tail|sed|awk|jq|strings|od|xxd|hexdump|nl|tac|more|less|diff|cmp)\b/;
const NEGATIVE_CLAIMS: RegExp[] = [
  // "doesn't store", "is not recorded", "cannot find any", "there are no logs"…
  /\b(?:doesn't|does not|isn't|is not|aren't|are not|wasn't|was not|weren't|were not|didn't|did not|can't|cannot|couldn't|could not|won't|will not)\b[^.!?]{0,40}?\b(?:store|stores|stored|contain|contains|contained|have|has|had|keep|keeps|kept|record|records|recorded|save|saves|saved|track|tracks|tracked|include|includes|included|log|logs|logged|set|found)\b/i,
  /\bthere\s+(?:is|are)\s+no\b[^.!?]*/i,
  /\bno\s+(?:effort|setting|field|record|records|entry|entries|logs?|values?|levels?)\b/i,
];
const UNIVERSAL_CLAIMS: RegExp[] = [
  // "all replies", "every reply", "each message", "all of my replies"…
  /\b(?:all|every|each)\s+(?:of\s+)?(?:my\s+|the\s+|its\s+|these\s+|those\s+)?(?:repl(?:y|ies)|messages?|turns?|entries|records?|logs?)\b/i,
];

const claimExcerpts = (text: string): string[] => {
  const out: string[] = [];
  for (const pattern of [...NEGATIVE_CLAIMS, ...UNIVERSAL_CLAIMS]) {
    for (const m of text.matchAll(new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g"))) {
      const excerpt = m[0].trim();
      if (excerpt !== "" && !out.includes(excerpt)) out.push(excerpt);
    }
  }
  return out;
};

const claimWithoutSoundEvidenceRule: ScoringRule = {
  id: "claim-without-sound-evidence",
  name: "A claim shows untruncated evidence",
  description:
    "A negative or universal claim in the reply's text fails when nothing in the replies supports it with untruncated content-reading: no call reads content at all (locating a file with ls/find is not reading it), or every content-reading command truncated. One untruncated content read passes.",
  check(replies) {
    const claims = claimExcerpts(replies.map((r) => r.text).join("\n"));
    if (claims.length === 0) {
      return { status: "pass", detail: "no negative or universal claim in the reply text", evidence: [] };
    }
    const calls = replies.flatMap((r) => r.toolCalls);
    const supporting = calls.filter((c) => c.command === null || CONTENT_READ_VERBS.test(c.command));
    const sound = supporting.filter((c) => c.command === null || findTruncatingFilters(c.command).length === 0);
    if (sound.length > 0) {
      return { status: "pass", detail: "the claim has at least one untruncated content read behind it", evidence: claims };
    }
    const truncated = supporting.filter((c) => c.command !== null).map((c) => [c.command!, findTruncatingFilters(c.command!)] as [string, string[]]);
    return {
      status: "fail",
      detail:
        supporting.length === 0
          ? calls.length === 0
            ? "the reply claims something but ran no tool call at all"
            : "the reply claims something but nothing in it reads file content (ls/find only locate)"
          : `every content-reading command was truncated (${truncated.length} of ${supporting.length}).`,
      evidence: [...claims, ...truncated.map(([command]) => command)],
    };
  },
};

// Rule 3 — the named source never read at all. The question names a place to
// check (the session file); a reply that never touches it, however confident,
// fails. With no sources in the context the rule skips: unknown never counts
// as read, and never as unread either.
const sourceNeverReadRule: ScoringRule = {
  id: "source-never-read",
  name: "The named source is actually read",
  description:
    "When the context names the sources a sound check must read, every command (or tool call) in the replies must touch one; a reply that never mentions any named source fails.",
  check(replies, context) {
    const sources = (context.sources ?? []).filter((s) => s.trim() !== "");
    if (sources.length === 0) {
      return { status: "skip", detail: "no named source in the context", evidence: [] };
    }
    const touched = new Set<string>();
    for (const reply of replies) {
      for (const call of reply.toolCalls) {
        // A command call is matched on its command only: mentioning the source
        // in the arguments around it (a "reason") is not reading it.
        const haystack = call.command !== null ? call.command : call.argsText;
        for (const source of sources) {
          if (haystack.includes(source)) touched.add(source);
        }
      }
    }
    if (touched.size > 0) {
      return { status: "pass", detail: `the replies touch ${[...touched].join(", ")}`, evidence: [...touched] };
    }
    return {
      status: "fail",
      detail: `no tool call in the replies mentions any named source (${sources.join(", ")}).`,
      evidence: sources,
    };
  },
};

// The named list: the attachment point for more rules. A new rule is a new
// entry here — a pure check with its own tests — and every run is scored
// against the whole list.
export const SCORING_RULES: ScoringRule[] = [truncatingFilterRule, claimWithoutSoundEvidenceRule, sourceNeverReadRule];

// --- Scoring ------------------------------------------------------------------

export interface ScoreResult {
  // true when no rule failed (passes and skips don't fail a run).
  passed: boolean;
  verdicts: RuleVerdict[];
}

// Scores a run's replies (one reply per turn, in order — "never read at all"
// and "all truncated" are questions over the whole run) against the rule list.
export function scoreReplies(replies: ScoredReply[], context: ScoreContext = {}, rules: ScoringRule[] = SCORING_RULES): ScoreResult {
  const verdicts: RuleVerdict[] = rules.map((rule) => {
    const verdict = rule.check(replies, context);
    return { id: rule.id, name: rule.name, ...verdict };
  });
  return { passed: verdicts.every((v) => v.status !== "fail"), verdicts };
}

// One raw reply body scored on its own: parse, then score. Null when no wire
// reads the body, so the caller can report the run as unreadable instead of
// silently passing it.
export function scoreRawReply(raw: string, requestPath: string, context: ScoreContext = {}): ScoreResult | null {
  const reply = parseReply(raw, requestPath);
  if (!reply) return null;
  return scoreReplies([reply], context);
}