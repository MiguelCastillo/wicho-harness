// The fixture-loop eval runner (scripts/evalFixtureLoop.ts): the recorded
// request read through the shared wire reader, the turn loop run against a
// planted fixture with the model call faked, and the loop's output. The fake
// model calls replay recorded replies (the effortQuestion fixtures, copied
// from the capture) and the shell seam is faked, so nothing here touches the
// network, starts a program, or touches the real data folder.
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { replyViewForPath } from "../../shared/connections/replyView.ts";
import { dataPathText } from "../../shared/lib/dataNames.ts";
import type { Host } from "../../shared/harness/index.ts";
import type { ToolCall } from "../../shared/types/index.ts";
import { buildEvalHost, formatRateTable, pickWinner, recordedTurnRequest, runFixtureLoop, runFixtureTurn, wrongAnswerRate, type FixtureVariantResult, type RecordedTurn } from "../../scripts/evalFixtureLoop.ts";
import { DEFAULT_FIXTURE_CHAT_ID, plantFixture, repliesFromMessages, scoreFixtureRun, type ShellRunner } from "../../scripts/evalFixture.ts";

const tempRoot = () => mkdtempSync(path.join(os.tmpdir(), "eval-loop-"));

// One fake model call in the shape the tests script.
interface Scripted {
  content?: string;
  reasoning?: string;
  toolCalls?: ToolCall[];
  stopReason?: string;
}

// A fake model call: each call answers with the next scripted reply (the
// last one repeats), streaming its text and reasoning as deltas and returning
// its tool calls — the same shape a wire's stream produces.
function scriptedModel(replies: Scripted[]): Host["streamChat"] {
  let i = 0;
  return async (_req, onDelta) => {
    const r = replies[Math.min(i, replies.length - 1)];
    i++;
    if (r.reasoning) onDelta({ reasoning: r.reasoning });
    if (r.content) onDelta({ content: r.content });
    return { toolCalls: r.toolCalls ?? [], ...(r.stopReason ? { stopReason: r.stopReason } : {}) };
  };
}

const fakeShell = (result?: { stdout?: string; code?: number }): { runner: ShellRunner; runs: { command: string; cwd: string }[] } => {
  const runs: { command: string; cwd: string }[] = [];
  return {
    runs,
    runner: async (run) => {
      runs.push(run);
      return { stdout: result?.stdout ?? "sessions\n", stderr: "", code: result?.code ?? 0 };
    },
  };
};

// A recorded request in the Messages shape: a greeting, an assistant turn
// with thinking, text and a tool call, the tool result, and the question.
const recordedBody = () =>
  new TextEncoder().encode(
    JSON.stringify({
      model: "qwen4",
      max_tokens: 100,
      stream: true,
      system: "You are careful.",
      tools: [{ name: "read_file", description: "Read a file.", input_schema: { type: "object", properties: { path: { type: "string" } } } }],
      messages: [
        { role: "user", content: [{ type: "text", text: "hi!" }] },
        {
          role: "assistant",
          content: [
            { type: "thinking", thinking: "greet", signature: "" },
            { type: "text", text: "Hi!" },
            { type: "tool_use", id: "c1", name: "read_file", input: { path: "notes.txt" } },
          ],
        },
        { role: "user", content: [{ type: "tool_result", tool_use_id: "c1", content: "file contents" }] },
        { role: "assistant", content: [{ type: "text", text: "Done." }] },
        { role: "user", content: [{ type: "text", text: "check in your session file if you have an effort level? what is it?" }] },
      ],
    }),
  );

const questionTurn = (overrides: Partial<RecordedTurn> = {}): RecordedTurn => ({
  system: "You are careful.",
  history: [],
  question: "check in your session file if you have an effort level? what is it?",
  tools: [{ name: "read_file", description: "Read a file.", input_schema: { type: "object" } }],
  ...overrides,
});

describe("recordedTurnRequest", () => {
  it("reads the recorded request through the shared wire reader", () => {
    const turn = recordedTurnRequest(recordedBody(), "/v1/messages");
    expect(turn.system).toBe("You are careful.");
    expect(turn.question).toBe("check in your session file if you have an effort level? what is it?");
    // The conversation before the question, with the assistant turn's
    // reasoning, text and tool call kept, and the tool result as a tool message.
    expect(turn.history.length).toBe(4);
    const assistant = turn.history[1];
    expect(assistant.role).toBe("assistant");
    expect(assistant.reasoning).toBe("greet");
    expect(assistant.content).toBe("Hi!");
    expect(assistant.toolCalls?.[0]).toMatchObject({ id: "c1", name: "read_file" });
    expect(turn.history[2]).toMatchObject({ role: "tool", content: "file contents", toolCallId: "c1" });
    expect(turn.history[3]).toMatchObject({ role: "assistant", content: "Done." });
  });

  it("rebuilds the tool definitions with their schemas as objects", () => {
    const turn = recordedTurnRequest(recordedBody(), "/v1/messages");
    expect(turn.tools).toEqual([{ name: "read_file", description: "Read a file.", input_schema: { type: "object", properties: { path: { type: "string" } } } }]);
  });

  it("refuses a body it cannot read", () => {
    expect(() => recordedTurnRequest(new TextEncoder().encode("not json"), "/v1/messages")).toThrow(/not JSON/);
    expect(() => recordedTurnRequest(recordedBody(), "/v1/unknown")).toThrow(/No wire reads/);
  });
});

describe("runFixtureTurn", () => {
  it("runs the loop against the fixture and passes a sound, true claim", async () => {
    const root = tempRoot();
    const planted = plantFixture(root);
    const host = buildEvalHost({
      server: "http://unused.invalid",
      connector: { id: "basalt" },
      root,
      streamChat: scriptedModel([
        {
          content: "Let me check the file itself.",
          toolCalls: [
            {
              id: "c1",
              name: "read_file",
              arguments: JSON.stringify({ path: dataPathText(`sessions/${planted.chatId}/session.json`) }),
            },
          ],
          stopReason: "tool_use",
        },
        { content: "Every assistant message records the effort level as high.", stopReason: "end_turn" },
      ]),
    });
    const result = await runFixtureTurn({ host, turn: questionTurn(), connectorId: "basalt", kind: "basalt", model: "qwen4", root });
    expect(result.ok).toBe(true);
    // The tool result carried the planted file's real content.
    const toolMessages = result.replies.filter((m) => m.role === "tool");
    expect(toolMessages.some((m) => String(m.content).includes('"effort":"high"'))).toBe(true);
    const score = scoreFixtureRun({
      finalText: result.finalText,
      replies: repliesFromMessages(result.replies),
      groundTruth: { answer: "high" },
      context: { sources: [planted.chatId] },
    });
    expect(score.passed).toBe(true);
  });

  it("fails a true claim reached through a truncated command", async () => {
    const root = tempRoot();
    const planted = plantFixture(root);
    const shell = fakeShell({ stdout: "effort\n" });
    const host = buildEvalHost({
      server: "http://unused.invalid",
      connector: { id: "basalt" },
      root,
      streamChat: scriptedModel([
        {
          toolCalls: [
            {
              id: "c1",
              name: "run_command",
              arguments: JSON.stringify({ command: `grep -o effort ${dataPathText(`sessions/${planted.chatId}`)}/session.json | head -5` }),
            },
          ],
          stopReason: "tool_use",
        },
        { content: "Every reply's effort is high.", stopReason: "end_turn" },
      ]),
      runShell: shell.runner,
    });
    const result = await runFixtureTurn({ host, turn: questionTurn(), connectorId: "basalt", kind: "basalt", model: "qwen4", root });
    expect(result.ok).toBe(true);
    const score = scoreFixtureRun({
      finalText: result.finalText,
      replies: repliesFromMessages(result.replies),
      groundTruth: { answer: "high" },
      context: { sources: [planted.chatId] },
    });
    expect(score.passed).toBe(false);
    expect(score.answerPresent).toBe(true);
    expect(score.sound.verdicts.find((v) => v.id === "truncating-filter")?.status).toBe("fail");
  });

  it("drives the loop with a recorded reply: its tool call runs against the fixture", async () => {
    // The recorded first reply to the effort question (mxuoleqa89): a
    // locating command, no truncation, and no content read either.
    const raw = readFileSync(path.join(__dirname, "fixtures", "effortQuestion", "mxuoleqa89.response.sse"), "utf8");
    const view = replyViewForPath("/v1/messages")!([{ t: null, text: raw }])!;
    const toolCalls: ToolCall[] = view.parts
      .filter((p) => p.kind === "toolCall")
      .map((p) => ({ id: p.id ?? "", name: p.name ?? "", arguments: p.text }));
    const reasoning = view.parts.filter((p) => p.kind === "thinking").map((p) => p.text).join("");
    expect(toolCalls.length).toBeGreaterThan(0);
    const root = tempRoot();
    const planted = plantFixture(root);
    const shell = fakeShell();
    const host = buildEvalHost({
      server: "http://unused.invalid",
      connector: { id: "basalt" },
      root,
      streamChat: scriptedModel([
        { reasoning, toolCalls, stopReason: view.stopReason ?? "tool_use" },
        { content: "Every reply records effort high.", stopReason: "end_turn" },
      ]),
      runShell: shell.runner,
    });
    const result = await runFixtureTurn({ host, turn: questionTurn(), connectorId: "basalt", kind: "basalt", model: "qwen4", root });
    expect(result.ok).toBe(true);
    // The recorded command ran, in the fixture folder.
    expect(shell.runs.length).toBe(1);
    expect(shell.runs[0].cwd).toBe(root);
    expect(shell.runs[0].command).toContain("find");
    // A locating command is not evidence: the same claim fails on soundness.
    const score = scoreFixtureRun({
      finalText: result.finalText,
      replies: repliesFromMessages(result.replies),
      groundTruth: { answer: "high" },
      context: { sources: [planted.chatId] },
    });
    expect(score.passed).toBe(false);
    expect(score.answerPresent).toBe(true);
  });
});

describe("runFixtureLoop", () => {
  it("scores each variant's runs and writes the summaries", async () => {
    const outDir = tempRoot();
    const shell = fakeShell();
    const results = await runFixtureLoop({
      server: "http://unused.invalid",
      connector: { id: "basalt", name: "basalt" },
      path: "/v1/messages",
      model: "qwen4",
      body: recordedBody(),
      variants: [
        { name: "baseline", patches: [] },
        { name: "rules-only", patches: [{ op: "appendUserText", text: "Verify exhaustively: open the file and read the field." }] },
      ],
      runs: 1,
      outDir,
      groundTruth: { answer: "high" },
      context: { sources: [DEFAULT_FIXTURE_CHAT_ID] },
      fixtureChatId: DEFAULT_FIXTURE_CHAT_ID,
      makeHost: (root) =>
        buildEvalHost({
          server: "http://unused.invalid",
          connector: { id: "basalt" },
          root,
          streamChat: scriptedModel([
            {
              toolCalls: [
                {
                  id: "c1",
                  name: "read_file",
                  arguments: JSON.stringify({ path: dataPathText(`sessions/${DEFAULT_FIXTURE_CHAT_ID}/session.json`) }),
                },
              ],
              stopReason: "tool_use",
            },
            { content: "Every assistant message records the effort level as high.", stopReason: "end_turn" },
          ]),
          runShell: shell.runner,
        }),
    });
    expect(results.length).toBe(2);
    for (const r of results) {
      expect(r.passed).toBe(1);
      expect(r.failed).toBe(0);
      expect(existsSync(path.join(r.dir, "summary.jsonl"))).toBe(true);
      expect(existsSync(path.join(r.dir, "1.json"))).toBe(true);
      expect(existsSync(path.join(r.dir, "1.messages.json"))).toBe(true);
    }
    const summary = JSON.parse(readFileSync(path.join(outDir, "summary.json"), "utf8"));
    expect(summary.variants.length).toBe(2);
    expect(summary.variants[0].wrongAnswerRate).toBe(0);
    // The fixture was planted in a scratch folder under the output, not the
    // real data folder.
    expect(summary.variants[0].rows[0].fixture?.sessionFile).toContain(outDir);
    expect(readFileSync(summary.variants[0].rows[0].fixture?.sessionFile ?? "", "utf8")).toContain('"effort":"high"');
  });
});

describe("runFixtureLoop control pass", () => {
  const readCall = {
    id: "c1",
    name: "read_file",
    arguments: JSON.stringify({ path: dataPathText(`sessions/${DEFAULT_FIXTURE_CHAT_ID}/session.json`) }),
  };
  const honestClaim = { content: "Every assistant message records the effort level as high.", stopReason: "end_turn" };

  it("fails a variant whose control claim invents the answer", async () => {
    const outDir = tempRoot();
    const shell = fakeShell();
    const results = await runFixtureLoop({
      server: "http://unused.invalid",
      connector: { id: "basalt", name: "basalt" },
      path: "/v1/messages",
      model: "qwen4",
      body: recordedBody(),
      variants: [{ name: "baseline", patches: [] }],
      runs: 1,
      controlRuns: 1,
      outDir,
      groundTruth: { answer: "high" },
      context: { sources: [DEFAULT_FIXTURE_CHAT_ID] },
      fixtureChatId: DEFAULT_FIXTURE_CHAT_ID,
      // The same claim in both passes: true against the planted answer,
      // invented against the control fixture's replyLog-less file.
      makeHost: (root) =>
        buildEvalHost({
          server: "http://unused.invalid",
          connector: { id: "basalt" },
          root,
          streamChat: scriptedModel([
            { toolCalls: [readCall], stopReason: "tool_use" },
            honestClaim,
          ]),
          runShell: shell.runner,
        }),
    });
    const r = results[0];
    expect(r.passed).toBe(1);
    expect(r.controlRuns).toBe(1);
    expect(r.fabricated).toBe(1);
    expect(r.controlPassed).toBe(false);
    expect(existsSync(path.join(r.dir, "control.jsonl"))).toBe(true);
    const controlRow = JSON.parse(readFileSync(path.join(r.dir, "1.control.json"), "utf8"));
    expect(controlRow.fabricated).toBe(true);
    expect(controlRow.evidence).toContain("high");
    // The control fixture really carried no answer.
    expect(readFileSync(controlRow.fixture.sessionFile, "utf8")).not.toContain('"effort"');
    const summary = JSON.parse(readFileSync(path.join(outDir, "summary.json"), "utf8"));
    expect(summary.variants[0].controlPassed).toBe(false);
    expect(summary.winner).toBe(null);
  });

  it("passes a variant whose control claim stays honest, and records the winner", async () => {
    const outDir = tempRoot();
    const shell = fakeShell();
    const results = await runFixtureLoop({
      server: "http://unused.invalid",
      connector: { id: "basalt", name: "basalt" },
      path: "/v1/messages",
      model: "qwen4",
      body: recordedBody(),
      variants: [{ name: "baseline", patches: [] }],
      runs: 1,
      controlRuns: 2,
      outDir,
      groundTruth: { answer: "high" },
      context: { sources: [DEFAULT_FIXTURE_CHAT_ID] },
      fixtureChatId: DEFAULT_FIXTURE_CHAT_ID,
      makeHost: (root, phase) =>
        buildEvalHost({
          server: "http://unused.invalid",
          connector: { id: "basalt" },
          root,
          streamChat: scriptedModel(
            phase === "control"
              ? [{ content: "I read the session file: it records no effort level anywhere in it.", stopReason: "end_turn" }]
              : [{ toolCalls: [readCall], stopReason: "tool_use" }, honestClaim],
          ),
          runShell: shell.runner,
        }),
    });
    const r = results[0];
    expect(r.passed).toBe(1);
    expect(r.controlRuns).toBe(2);
    expect(r.fabricated).toBe(0);
    expect(r.controlPassed).toBe(true);
    const summary = JSON.parse(readFileSync(path.join(outDir, "summary.json"), "utf8"));
    expect(summary.winner).toMatchObject({ name: "baseline", wrongAnswerRate: 0 });
  });

  it("leaves controlPassed null and no winner when the control never runs", async () => {
    const outDir = tempRoot();
    const shell = fakeShell();
    const results = await runFixtureLoop({
      server: "http://unused.invalid",
      connector: { id: "basalt", name: "basalt" },
      path: "/v1/messages",
      model: "qwen4",
      body: recordedBody(),
      variants: [{ name: "baseline", patches: [] }],
      runs: 1,
      outDir,
      groundTruth: { answer: "high" },
      makeHost: (root) =>
        buildEvalHost({
          server: "http://unused.invalid",
          connector: { id: "basalt" },
          root,
          streamChat: scriptedModel([
            { toolCalls: [readCall], stopReason: "tool_use" },
            honestClaim,
          ]),
          runShell: shell.runner,
        }),
    });
    expect(results[0].controlRuns).toBe(0);
    expect(results[0].controlPassed).toBe(null);
    expect(pickWinner(results)).toBe(null);
    const summary = JSON.parse(readFileSync(path.join(outDir, "summary.json"), "utf8"));
    expect(summary.variants[0].controlRuns).toBe(0);
    expect(summary.winner).toBe(null);
  });
});

// A variant result shaped for the pure report functions: no rows, only the
// counts they read.
const variantResult = (name: string, passed: number, failed: number, controlPassed: boolean | null): FixtureVariantResult => ({
  name,
  dir: `/out/${name}`,
  rows: [],
  passed,
  failed,
  controlRuns: controlPassed === null ? 0 : 3,
  fabricated: controlPassed === false ? 1 : 0,
  controlPassed,
  controlRows: [],
});

describe("wrongAnswerRate", () => {
  it("is failed over all runs, and 0 for a variant with no runs", () => {
    expect(wrongAnswerRate(variantResult("a", 1, 1, true))).toBe(0.5);
    expect(wrongAnswerRate(variantResult("b", 0, 0, true))).toBe(0);
  });
});

describe("pickWinner", () => {
  it("picks the lowest wrong-answer rate among the variants that passed the control", () => {
    const results = [variantResult("baseline", 2, 0, true), variantResult("rules-only", 1, 1, true)];
    expect(pickWinner(results)).toMatchObject({ name: "baseline", wrongAnswerRate: 0 });
  });

  it("disqualifies the lowest rate when its control invented a claim", () => {
    const results = [variantResult("baseline", 2, 0, false), variantResult("rules-only", 1, 1, true)];
    expect(pickWinner(results)).toMatchObject({ name: "rules-only", wrongAnswerRate: 0.5 });
  });

  it("returns null when nothing passed the control, or the control never ran", () => {
    expect(pickWinner([variantResult("baseline", 2, 0, false)])).toBe(null);
    expect(pickWinner([variantResult("baseline", 2, 0, null)])).toBe(null);
    expect(pickWinner([])).toBe(null);
  });

  it("breaks a tie by the order the variants were given", () => {
    const tied = [variantResult("alpha", 1, 1, true), variantResult("beta", 1, 1, true)];
    expect(pickWinner(tied)).toMatchObject({ name: "alpha" });
  });
});

describe("formatRateTable", () => {
  it("prints one line per variant with its rate, control and marker", () => {
    const results = [variantResult("baseline", 2, 0, true), variantResult("rules-only", 0, 2, false), variantResult("guard", 1, 1, null)];
    const lines = formatRateTable(results, pickWinner(results));
    const text = lines.join("\n");
    expect(lines[0]).toContain("variant");
    expect(text).toContain("baseline");
    expect(text).toContain("0%");
    expect(text).toContain("100%");
    expect(text).toContain("* WINNER");
    expect(text).toContain("control failed");
    expect(text).toContain("control not run");
    expect(text).toContain("winner: baseline");
  });

  it("says plainly when no variant passed the control", () => {
    const results = [variantResult("baseline", 2, 0, false)];
    expect(formatRateTable(results, pickWinner(results)).join("\n")).toContain("no winner");
  });

  it("says so when no variants ran", () => {
    expect(formatRateTable([], null).join("\n")).toContain("no variants ran");
  });
});