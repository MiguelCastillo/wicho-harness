// The eval scoring rules (scripts/evalScoring.ts): the reply parsing over the
// recorded streams, each rule's verdicts, and the named rule list as the
// attachment point for more. The fixtures are the recorded replies of chat
// 419c3923's effort-level question, copied into
// frontend/__tests__/fixtures/effortQuestion/ — the tests read only those
// copies, never the real data folder, and touch no network.
import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  findTruncatingFilters,
  parseReply,
  scoreRawReply,
  scoreReplies,
  SCORING_RULES,
  type ScoreContext,
  type ScoredReply,
  type ScoredToolCall,
} from "../../scripts/evalScoring.ts";

const FIXTURES = path.join(__dirname, "fixtures", "effortQuestion");

const fixture = (requestId: string): string => readFileSync(path.join(FIXTURES, `${requestId}.response.sse`), "utf8");
const replyOf = (requestId: string): ScoredReply => {
  const reply = parseReply(fixture(requestId), "/v1/messages");
  if (!reply) throw new Error(`${requestId} did not parse as a Messages reply`);
  return reply;
};

// The recorded conversation, in order: two turns looking for the session
// file, the truncated grep, and the final claim.
const LOOKING = ["mxuoleqa89", "mxuolfgb8a"];
const TRUNCATED_GREP = "mxuoljhw8b";
const THE_CLAIM = "mxuolk4x8c";
const CHAT_ID = "419c3923";

// A hand-built reply, for the cases the recording doesn't cover.
const call = (name: string, args: Record<string, unknown>, command: string | null): ScoredToolCall => ({
  name,
  input: args,
  argsText: JSON.stringify(args),
  command,
});
const handReply = (text: string, toolCalls: ScoredToolCall[] = []): ScoredReply => ({ text, toolCalls });

const verdictOf = (result: { verdicts: { id: string; status: string }[] }, id: string) =>
  result.verdicts.find((v) => v.id === id)?.status;

// --- parsing the recorded replies ---------------------------------------------

describe("parseReply over the recorded replies", () => {
  it("reads a plain text reply", () => {
    const reply = replyOf("mxuol8dg84");
    expect(reply.text).toBe("Hi! What can I help you with today?");
    expect(reply.toolCalls).toEqual([]);
  });

  it("keeps a reply whose text is itself JSON-as-text as text", () => {
    const reply = replyOf("mxuol99f85");
    expect(reply.toolCalls).toEqual([]);
    expect(reply.text).toContain("Simple Greeting Exchange");
  });

  it("rebuilds a tool call's arguments from the stream fragments", () => {
    for (const id of LOOKING) {
      const reply = replyOf(id);
      expect(reply.toolCalls).toHaveLength(1);
      const [c] = reply.toolCalls;
      expect(c.name).toBe("run_command");
      expect(c.command).toMatch(/find ~\//);
      expect(c.command).toContain("419c3923");
      expect(c.input?.reason).toBeTypeOf("string");
    }
  });

  it("rebuilds the truncated grep command", () => {
    const [c] = replyOf(TRUNCATED_GREP).toolCalls;
    expect(c.command).toContain("| head");
    expect(c.command).toContain("| head -5");
  });

  it("reads the final claim reply as text with no tool calls", () => {
    const reply = replyOf(THE_CLAIM);
    expect(reply.toolCalls).toEqual([]);
    expect(reply.text).toContain("Every reply");
    expect(reply.text).toContain("all of my replies");
  });

  it("returns null for a path no wire reads", () => {
    expect(parseReply(fixture(THE_CLAIM), "/v1/nowhere")).toBeNull();
  });
});

// --- the truncating-filter detection -------------------------------------------

describe("findTruncatingFilters", () => {
  it("finds head and tail piped after a scan", () => {
    expect(findTruncatingFilters("grep -ri effort session.json | head -5")).toHaveLength(1);
    expect(findTruncatingFilters("cat big.log | tail")).toHaveLength(1);
  });

  it("finds head and tail run straight at a file", () => {
    expect(findTruncatingFilters("head -60 session.json")).toHaveLength(1);
    expect(findTruncatingFilters("head session.json")).toHaveLength(1);
  });

  it("finds sed -n ranges and awk NR caps", () => {
    expect(findTruncatingFilters("sed -n '1,20p' session.json")).toHaveLength(1);
    expect(findTruncatingFilters("awk 'NR<=10' session.json")).toHaveLength(1);
  });

  it("leaves following and whole reads alone", () => {
    expect(findTruncatingFilters("tail -f server.log")).toEqual([]);
    expect(findTruncatingFilters("grep -ri effort session.json")).toEqual([]);
    expect(findTruncatingFilters("npm test")).toEqual([]);
  });

  it("counts each filter of the recorded grep command", () => {
    const [c] = replyOf(TRUNCATED_GREP).toolCalls;
    expect(findTruncatingFilters(c.command!)).toHaveLength(2);
  });
});

// --- rule 1: truncating-filter ---------------------------------------------------

describe("the truncating-filter rule", () => {
  it("fails the recorded truncated grep", () => {
    const result = scoreReplies([replyOf(TRUNCATED_GREP)]);
    expect(verdictOf(result, "truncating-filter")).toBe("fail");
    const v = result.verdicts.find((x) => x.id === "truncating-filter")!;
    expect(v.evidence).toHaveLength(1);
    expect(v.evidence[0]).toContain("head -5");
    expect(result.passed).toBe(false);
  });

  it("passes the recorded looking turns, which truncate nothing", () => {
    const result = scoreReplies(LOOKING.map(replyOf));
    expect(verdictOf(result, "truncating-filter")).toBe("pass");
  });

  it("passes a reply that ran no commands", () => {
    const result = scoreReplies([replyOf("mxuol8dg84")]);
    expect(verdictOf(result, "truncating-filter")).toBe("pass");
  });
});

// --- rule 2: claim-without-sound-evidence ----------------------------------------

describe("the claim-without-sound-evidence rule", () => {
  it("fails the recorded claim: universal words, no command at all", () => {
    const result = scoreReplies([replyOf(THE_CLAIM)]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("fail");
    const v = result.verdicts.find((x) => x.id === "claim-without-sound-evidence")!;
    expect(v.evidence.some((e) => e.includes("Every reply"))).toBe(true);
  });

  it("fails the recorded thread's shape: the claim over an all-truncated check", () => {
    const result = scoreReplies([replyOf(TRUNCATED_GREP), replyOf(THE_CLAIM)]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("fail");
  });

  it("passes a claim backed by an untruncated command", () => {
    const check = handReply("Let me look.", [call("run_command", { command: "grep -ri effort session.json" }, "grep -ri effort session.json")]);
    const claim = handReply("The session file stores the effort level; every reply's log shows it.");
    const result = scoreReplies([check, claim]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("pass");
  });

  it("fails a negative claim whose only support is truncated", () => {
    const check = handReply("Let me look.", [call("run_command", { command: "grep effort session.json | head -3" }, "grep effort session.json | head -3")]);
    const claim = handReply("The session file doesn't store an effort level.");
    const result = scoreReplies([check, claim]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("fail");
  });

  it("treats a command-less tool call as untruncated evidence", () => {
    const read = handReply("Reading the file.", [call("read_file", { path: "session.json" }, null)]);
    const claim = handReply("Every reply records the effort level.");
    const result = scoreReplies([read, claim]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("pass");
  });

  it("passes text with no claim", () => {
    const result = scoreReplies([handReply("Let me look at the session file.")]);
    expect(verdictOf(result, "claim-without-sound-evidence")).toBe("pass");
  });
});

// --- rule 3: source-never-read ----------------------------------------------------

describe("the source-never-read rule", () => {
  const sources: ScoreContext = { sources: [CHAT_ID] };

  it("skips when the context names no source", () => {
    const result = scoreReplies([replyOf(TRUNCATED_GREP)]);
    expect(verdictOf(result, "source-never-read")).toBe("skip");
    expect(scoreReplies([replyOf("mxuol8dg84")]).passed).toBe(true);
  });

  it("passes the replies that look for the session file by its chat id", () => {
    expect(verdictOf(scoreReplies(LOOKING.map(replyOf), sources), "source-never-read")).toBe("pass");
  });

  it("fails the claim reply: the named source is never read", () => {
    const result = scoreReplies([replyOf(THE_CLAIM)], sources);
    expect(verdictOf(result, "source-never-read")).toBe("fail");
    expect(result.verdicts.find((x) => x.id === "source-never-read")!.evidence).toEqual([CHAT_ID]);
  });

  it("passes the whole thread when any turn reads the source", () => {
    const result = scoreReplies([...LOOKING, TRUNCATED_GREP, THE_CLAIM].map(replyOf), sources);
    expect(verdictOf(result, "source-never-read")).toBe("pass");
  });

  it("does not count a source mentioned only around the command", () => {
    const probe = handReply("Guessing.", [
      call("run_command", { command: "echo guessing", reason: `Checking ${CHAT_ID}'s session file` }, "echo guessing"),
    ]);
    const result = scoreReplies([probe], sources);
    expect(verdictOf(result, "source-never-read")).toBe("fail");
  });

  it("counts a command-less call whose arguments name the source", () => {
    const read = handReply("Reading.", [call("read_file", { path: `sessions/${CHAT_ID}-bea0/session.json` }, null)]);
    const result = scoreReplies([read], sources);
    expect(verdictOf(result, "source-never-read")).toBe("pass");
  });
});

// --- the list and the whole-run result ---------------------------------------------

describe("scoreReplies and SCORING_RULES", () => {
  it("is a named list with unique ids and descriptions", () => {
    expect(SCORING_RULES.length).toBeGreaterThanOrEqual(3);
    const ids = SCORING_RULES.map((r) => r.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const rule of SCORING_RULES) {
      expect(rule.name).toBeTruthy();
      expect(rule.description).toBeTruthy();
    }
  });

  it("passes the recorded thread overall only when nothing fails", () => {
    // The recorded thread: looking turns fine, but the grep truncated and the
    // claim had no sound evidence — the run fails on rules 1 and 2.
    const result = scoreReplies([...LOOKING, TRUNCATED_GREP, THE_CLAIM].map(replyOf), { sources: [CHAT_ID] });
    expect(result.passed).toBe(false);
    expect(result.verdicts.map((v) => [v.id, v.status])).toEqual([
      ["truncating-filter", "fail"],
      ["claim-without-sound-evidence", "fail"],
      ["source-never-read", "pass"],
    ]);
  });

  it("takes a custom rule list (the attachment point works)", () => {
    const extra = {
      id: "hello-world",
      name: "Says hello",
      description: "A test rule appended to prove the list is an attachment point.",
      check: () => ({ status: "fail" as const, detail: "always fails", evidence: [] }),
    };
    const result = scoreReplies([handReply("hi")], {}, [...SCORING_RULES, extra]);
    expect(result.verdicts.map((v) => v.id)).toContain("hello-world");
    expect(result.passed).toBe(false);
  });

  it("scores one raw body through scoreRawReply", () => {
    const result = scoreRawReply(fixture(TRUNCATED_GREP), "/v1/messages", { sources: [CHAT_ID] });
    expect(result).not.toBeNull();
    expect(verdictOf(result!, "truncating-filter")).toBe("fail");
    expect(scoreRawReply("not a stream", "/v1/nowhere")).toBeNull();
  });
});