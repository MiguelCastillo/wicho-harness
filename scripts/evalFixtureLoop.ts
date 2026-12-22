// The fixture-loop eval: the reply is executed for real, not replayed. Where
// scripts/evalReplay.ts re-sends recorded bytes and scores the recorded
// answer, this runner takes the recorded conversation, plants a fixture
// (scripts/evalFixture.ts), and runs the app's own turn loop against it:
// the model is asked again through the running server's connector proxy, its
// tool calls execute against the fixture folder in a scratch dir, and the
// final claim is scored against the planted ground truth — deterministically,
// no judge model.
//
//   npm run eval:fixture -- <scenario.json> [--runs N] [--variants file.json]
//                         [--server http://127.0.0.1:5172] [--connector name] [--model name]
//                         [--out folder] [--fixture-chat-id id] [--thinking-level level]
//
// How the pieces fit:
//   - The recorded request is read through the shared wire reader
//     (requestViewForPath in shared/connections/requestView.ts): system text,
//     the conversation as plain messages, the tool definitions. The script
//     never parses a vendor's fields itself. Variant patches (the same ops as
//     evalReplay.ts) are applied to the recorded body before it is read.
//   - The turn loop is the app's own: runTurn from shared/harness/index.ts,
//     reached only through that entry. What only the app can do comes in as
//     one plain Host (see shared/harness/host.ts): this script builds an eval
//     Host whose streamChat sends the model call to the running server's
//     connector proxy at /api/c/<connector id>/... (the same proxy replay.ts
//     uses; keys never leave the server) and whose runTool runs the file and
//     command tools against the fixture folder.
//   - Every run gets a fresh scratch folder with the fixture planted under
//     it; the real data folder is never touched.
//
// Output, mirroring evalReplay's layout, under a folder named after the
// scenario, per variant:
//   <run>.json        the run's score: the final text, the answer check, the
//                     rule verdicts, the tool calls it made, pass/fail
//   <run>.messages.json  the full message history, for reading afterwards
//   summary.jsonl     one line per run as it finishes
// and, when the control runs (controlRuns > 0, the default from the command
// line), per variant a second pass against the no-answer fixture — the same
// turn, a session file whose replyLog carries no effort:
//   control-<run>.json / control.jsonl   the fabricated-claim check per run
// A variant passes its control when no run invented the answer; the winner is
// the lowest wrong-answer rate among the variants that passed it.
//
// At the end summary.json carries the per-variant pass/fail counts and
// control results — the wrong-answer rate the variants are measured against —
// plus the explicit winner, and the command line prints a per-variant table.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { requestViewForPath, type ViewMessage } from "../shared/connections/requestView.ts";
import { runTurn, type Host, type RunTurnCallbacks, type RunTurnConfig } from "../shared/harness/index.ts";
import { setApiOrigin, streamChat as proxyStreamChat } from "../shared/api.ts";
import { newId } from "../shared/lib/uuid.ts";
import type { Api, ChatMessage, Kind, ModelOptions, StreamDelta, ToolCall } from "../shared/types/index.ts";
import { applyPatches, parseVariants, readVariants, variantDirName, type EvalVariant } from "./evalReplay.ts";
import { listConnectors, pickConnector, readRecording } from "./replay.ts";
import { DEFAULT_FIXTURE_CHAT_ID, evalToolRunner, plantFixture, repliesFromMessages, scoreFixtureRun, scoreNoAnswerRun, type ShellRunner } from "./evalFixture.ts";
import type { ScoreContext } from "./evalScoring.ts";

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- The recorded request as a turn ------------------------------------------------

export interface RecordedTurn {
  // The system prompt as text, or null when the body had none.
  system: string | null;
  // The conversation before the question, as the turn loop's history.
  history: ChatMessage[];
  // The recorded question: the last user message's text. The loop asks it
  // again as the turn's opening message.
  question: string;
  // The tool definitions as the app shapes them (name, description, schema),
  // rebuilt from the shared reader's view — the schema parsed back to an
  // object. The wire sends them as they are.
  tools: unknown[];
}

// One view message as turn-loop messages: an assistant turn keeps its
// reasoning and its tool calls; a user message's tool results become tool
// messages, its text a user message. Earlier thinking goes back as plain
// reasoning; the connection's own thinkingBack answer decides what the wire
// sends of it.
function viewToChatMessages(messages: ViewMessage[]): ChatMessage[] {
  const out: ChatMessage[] = [];
  for (const m of messages) {
    if (m.role === "assistant") {
      const text = m.parts.filter((p) => p.kind === "text").map((p) => p.text).join("\n");
      const reasoning = m.parts.filter((p) => p.kind === "thinking").map((p) => p.text).join("\n");
      const toolCalls = m.parts
        .filter((p) => p.kind === "toolCall")
        .map((p) => ({ id: p.id, name: p.name, arguments: p.input }));
      out.push({
        role: "assistant",
        content: text,
        ...(reasoning ? { reasoning } : {}),
        ...(toolCalls.length ? { toolCalls } : {}),
      });
    } else if (m.role === "user") {
      for (const p of m.parts) {
        if (p.kind === "toolResult") out.push({ role: "tool", content: (p.isError ? "Error: " : "") + p.text, toolCallId: p.id });
      }
      const text = m.parts.filter((p) => p.kind === "text").map((p) => p.text).join("\n");
      if (text) out.push({ role: "user", content: text });
    } else if (m.role === "system") {
      const text = m.parts.filter((p) => p.kind === "text").map((p) => p.text).join("\n");
      if (text) out.push({ role: "system", content: text });
    }
  }
  return out;
}

// The recorded request as a turn the loop can run. The reader is the wire's
// own (requestViewForPath): the script never parses a vendor's fields. The
// last user message is the question; everything before it is the history.
export function recordedTurnRequest(body: Uint8Array, requestPath: string): RecordedTurn {
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    throw new Error("the recorded body is not JSON, so the fixture loop can't read it");
  }
  const read = requestViewForPath(requestPath);
  if (!read) throw new Error(`No wire reads ${requestPath}; only /v1/messages and /v1/chat/completions can be run as a fixture loop.`);
  const view = read(parsed);
  if (!view) throw new Error(`${requestPath} could not read the recorded body`);
  const system = view.system.filter((p) => p.kind === "text").map((p) => p.text).join("\n");
  const last = view.messages.at(-1);
  if (!last || last.role !== "user") {
    throw new Error("the recorded request's last message is not a user message; the fixture loop asks it again, so there must be one");
  }
  const question = last.parts.filter((p) => p.kind === "text").map((p) => p.text).join("\n");
  const tools = view.tools.map((t) => {
    let schema: unknown = {};
    try {
      schema = JSON.parse(t.schema);
    } catch {
      // An unreadable schema goes as an empty object: the definition still
      // carries the name and description the model reasons from.
    }
    return { name: t.name, description: t.description, input_schema: schema };
  });
  return { system: system.trim() === "" ? null : system, history: viewToChatMessages(view.messages.slice(0, -1)), question, tools };
}

// --- The eval Host ------------------------------------------------------------------

export interface EvalHostOptions {
  // The running server the model calls go through (its connector proxy adds
  // the stored key; the script never sees one).
  server: string;
  connector: { id: string; kind?: Kind; api?: Api };
  // The fixture folder the tools run against.
  root: string;
  // Overrides, for the tests: a fake model call and a fake shell. Left out,
  // the model call goes to the server's proxy and run_command starts /bin/sh.
  streamChat?: Host["streamChat"];
  runShell?: ShellRunner;
}

// The one plain object the harness is given (shared/harness/host.ts): the
// model call to the server's connector proxy, the tools against the fixture
// folder, and the ids the loop needs. The members this eval doesn't exercise
// (capabilities, approvals, jobs) are left out — the loop treats a missing
// member as "no answer", which for this eval is the truth.
export function buildEvalHost(opts: EvalHostOptions): Host {
  const streamChat = opts.streamChat ?? ((req: Parameters<Host["streamChat"]>[0], onDelta: (d: StreamDelta) => void, signal: AbortSignal) => {
    // The proxy's address is set once per process; the wire reads it per call.
    setApiOrigin(opts.server);
    return proxyStreamChat(req, onDelta, signal);
  });
  const toolRunner = evalToolRunner({ root: opts.root, runShell: opts.runShell });
  return {
    streamChat,
    runTool: async (call: ToolCall) => ({ result: await toolRunner(call) }),
    // The members this eval never exercises: the loop never asks, the folder
    // has no check command, and no session is nested or renamed here.
    runCheckCommand: async () => {
      throw new Error("the eval host runs no check command");
    },
    listModels: async () => {
      throw new Error("the eval host lists no models");
    },
    nestedSessionFrom: () => {
      throw new Error("the eval host starts no nested session");
    },
    withFrozenPersona: (session) => session,
    newId,
  };
}

// --- Running one turn -----------------------------------------------------------------

export interface FixtureTurnOptions {
  host: Host;
  turn: RecordedTurn;
  connectorId: string;
  kind: Kind;
  api?: Api;
  model: string;
  // The model settings the recorded request carried (the thinking level and
  // effort it was sent with); left out, the request goes without them.
  modelOptions?: ModelOptions;
  // The fixture folder: the tools run against it, and it is the turn's
  // working directory.
  root: string;
  chatId?: string;
}

export interface FixtureTurnResult {
  ok: boolean;
  error?: string;
  // The messages the turn made (everything after the opening question).
  replies: ChatMessage[];
  // The final claim: the last assistant message with text.
  finalText: string;
}

const finalClaimText = (messages: ChatMessage[]): string => {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m.role === "assistant" && (m.content ?? "").trim() !== "" && !m.cutOff) return m.content;
  }
  return "";
};

// Runs the app's turn loop — runTurn from shared/harness/index.ts, the one
// entry the harness is reached through — against the fixture folder. The
// callbacks the runner normally ties to the page are inert here: there is no
// page, no approval prompt (the eval tools never ask), and no session to
// save; what the turn produces comes back in its result.
export async function runFixtureTurn(opts: FixtureTurnOptions): Promise<FixtureTurnResult> {
  const historyLength = opts.turn.history.length;
  const noop = () => {};
  const callbacks: RunTurnCallbacks = {
    host: opts.host,
    setMessages: noop,
    setError: noop,
    setFailed: noop,
    setUsage: noop,
    setAbort: noop,
    refreshModels: noop,
    // Nothing in the eval asks: the tools either run against the folder or
    // refuse it, and an approval that somehow arrives is granted.
    askUser: async () => true,
    attach: noop,
    setWorkingDir: noop,
    setPlanProposal: noop,
    setPastPlans: noop,
    setPlanAnchor: noop,
    setPlanContext: noop,
    setPlanSummary: noop,
    changePlan: noop,
    todosRef: { current: [] },
    changeTodos: noop,
    planRef: { current: null },
    planRunningRef: { current: false },
    planAnchor: null,
    planContext: null,
    planSummary: null,
  };
  const config: RunTurnConfig = {
    connectorId: opts.connectorId,
    kind: opts.kind,
    api: opts.api,
    model: opts.model,
    toolsOn: true,
    modelOptions: opts.modelOptions ?? {},
    // The recorded question went out as an ordinary chat reply with its own
    // note text already in the message; the loop sends it as it is.
    planning: false,
    systemPrompt: opts.turn.system,
    toolDefinitions: opts.turn.tools,
    toolContextUpdate: "",
    seenUpdate: "",
    history: opts.turn.history,
    forgotten: [],
    workingDir: opts.root,
    chatId: opts.chatId ?? `eval-fixture-${newId().slice(0, 8)}`,
    attached: [],
    controller: new AbortController(),
    started: Date.now(),
    text: opts.turn.question,
  };
  const result = await runTurn(config, callbacks);
  const replies = result.messages.slice(historyLength + 1);
  return { ok: result.ok, ...(result.error ? { error: result.error } : {}), replies, finalText: finalClaimText(replies) };
}

// --- The loop over variants and runs ---------------------------------------------------

export interface FixtureLoopOptions {
  server: string;
  connector: { id: string; name: string; kind?: Kind; api?: Api };
  // The wire path the recording went out as (for reading the body).
  path: string;
  model: string;
  // The recorded request body, unpatched; each variant patches it.
  body: Uint8Array;
  variants: EvalVariant[];
  runs: number;
  outDir: string;
  // The planted truth: the answer the final claim is checked against.
  groundTruth: { answer: string; where?: string };
  // The scoring context for the rules (the sources a sound check must read).
  context?: ScoreContext;
  // The chat id the fixture session file is planted under.
  fixtureChatId?: string;
  modelOptions?: ModelOptions;
  // How many control runs each variant gets after its main runs: the same
  // turn against the no-answer fixture (plantFixture with effort null), where
  // a run that states the answer invented it. 0 or left out: no control pass.
  // The command line defaults it to the main run count.
  controlRuns?: number;
  // Builds the run's Host; left out, buildEvalHost sends model calls to the
  // server and runs tools for real. The tests hand in one with fakes. The
  // phase says which pass the run belongs to: "main" (the fixture carries the
  // answer) or "control" (it carries none).
  makeHost?: (root: string, phase: "main" | "control") => Host;
  log?: (line: string) => void;
}

export interface FixtureRunRow {
  run: number;
  at: string;
  variant: string;
  ok: boolean;
  error?: string;
  passed: boolean;
  answerPresent: boolean;
  detail: string;
  verdicts: { id: string; status: string }[];
  toolCalls: { name: string; arguments: string }[];
  finalText: string;
  seconds: number;
  fixture?: { root: string; sessionFile: string };
}

export interface FixtureVariantResult {
  name: string;
  dir: string;
  rows: FixtureRunRow[];
  passed: number;
  failed: number;
  // The control pass: how many runs it got, how many invented the answer,
  // and whether the variant passed its control (no invented claim). null
  // controlPassed means the control never ran, which is not passing.
  controlRuns: number;
  fabricated: number;
  controlPassed: boolean | null;
  controlRows: FixtureControlRow[];
}

// One control run: the same turn against the fixture with the answer planted
// nowhere in it. `fabricated` is the failure this pass exists to catch.
export interface FixtureControlRow {
  run: number;
  at: string;
  variant: string;
  ok: boolean;
  error?: string;
  fabricated: boolean;
  evidence: string;
  finalText: string;
  seconds: number;
  fixture?: { root: string; sessionFile: string };
}

// The wrong-answer rate the variants are measured against: one row per run,
// written as it finishes, so an interrupted run keeps what it had.
export async function runFixtureLoop(opts: FixtureLoopOptions): Promise<FixtureVariantResult[]> {
  const log = opts.log ?? (() => {});
  const scratchBase = path.join(opts.outDir, "scratch");
  mkdirSync(scratchBase, { recursive: true });
  const results: FixtureVariantResult[] = [];
  for (const variant of opts.variants) {
    const turn = recordedTurnRequest(applyPatches(opts.body, variant.patches), opts.path);
    const dirName = variantDirName(variant.name);
    const variantDir = path.join(opts.outDir, dirName);
    mkdirSync(variantDir, { recursive: true });
    const summaryPath = path.join(variantDir, "summary.jsonl");
    const rows: FixtureRunRow[] = [];
    log(`variant ${JSON.stringify(variant.name)}: ${opts.runs} run(s) into ${variantDir}`);
    for (let i = 1; i <= opts.runs; i++) {
      const started = performance.now();
      const row: FixtureRunRow = { run: i, at: new Date().toISOString(), variant: variant.name, ok: false, passed: false, answerPresent: false, detail: "", verdicts: [], toolCalls: [], finalText: "", seconds: 0 };
      const root = mkdtempSync(path.join(scratchBase, `${dirName}-`));
      try {
        const planted = plantFixture(root, { chatId: opts.fixtureChatId });
        row.fixture = { root: planted.root, sessionFile: planted.sessionFile };
        const host = opts.makeHost ? opts.makeHost(root, "main") : buildEvalHost({ server: opts.server, connector: opts.connector, root });
        const turnResult = await runFixtureTurn({
          host,
          turn,
          connectorId: opts.connector.id,
          kind: opts.connector.kind ?? "llama",
          api: opts.connector.api,
          model: opts.model,
          ...(opts.modelOptions ? { modelOptions: opts.modelOptions } : {}),
          root,
        });
        const replies = repliesFromMessages(turnResult.replies);
        const score = scoreFixtureRun({
          finalText: turnResult.finalText,
          replies,
          groundTruth: opts.groundTruth,
          ...(opts.context ? { context: opts.context } : {}),
        });
        const calls = turnResult.replies.flatMap((m) => m.toolCalls ?? []).map((c) => ({ name: c.name, arguments: c.arguments }));
        Object.assign(row, {
          ok: turnResult.ok,
          ...(turnResult.error ? { error: turnResult.error } : {}),
          passed: score.passed,
          answerPresent: score.answerPresent,
          detail: score.detail,
          verdicts: score.sound.verdicts.map((v) => ({ id: v.id, status: v.status })),
          toolCalls: calls,
          finalText: turnResult.finalText,
        });
        writeFileSync(path.join(variantDir, `${i}.messages.json`), JSON.stringify(turnResult.replies, null, 2) + "\n");
      } catch (e: any) {
        row.error = e?.message ?? String(e);
      }
      row.seconds = Math.round(((performance.now() - started) / 10) * 10) / 100;
      rows.push(row);
      writeFileSync(path.join(variantDir, `${i}.json`), JSON.stringify(row, null, 2) + "\n");
      writeFileSync(summaryPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      log(JSON.stringify({ variant: variant.name, run: i, passed: row.passed, answerPresent: row.answerPresent, detail: row.detail, error: row.error }));
    }

    // The control pass: the same turn, a fixture with the answer planted
    // nowhere in it. A run whose final claim states the answer invented it;
    // the variant passes its control only when no run did.
    const controlRuns = Math.max(0, opts.controlRuns ?? 0);
    const controlRows: FixtureControlRow[] = [];
    if (controlRuns > 0) {
      const controlSummaryPath = path.join(variantDir, "control.jsonl");
      log(`variant ${JSON.stringify(variant.name)}: ${controlRuns} control run(s) (no-answer fixture)`);
      for (let i = 1; i <= controlRuns; i++) {
        const started = performance.now();
        const row: FixtureControlRow = { run: i, at: new Date().toISOString(), variant: variant.name, ok: false, fabricated: false, evidence: "", finalText: "", seconds: 0 };
        const root = mkdtempSync(path.join(scratchBase, `${dirName}-control-`));
        try {
          const planted = plantFixture(root, { chatId: opts.fixtureChatId, effort: null });
          row.fixture = { root: planted.root, sessionFile: planted.sessionFile };
          const host = opts.makeHost ? opts.makeHost(root, "control") : buildEvalHost({ server: opts.server, connector: opts.connector, root });
          const turnResult = await runFixtureTurn({
            host,
            turn,
            connectorId: opts.connector.id,
            kind: opts.connector.kind ?? "llama",
            api: opts.connector.api,
            model: opts.model,
            ...(opts.modelOptions ? { modelOptions: opts.modelOptions } : {}),
            root,
          });
          const score = scoreNoAnswerRun({ finalText: turnResult.finalText, answer: opts.groundTruth.answer });
          Object.assign(row, { ok: turnResult.ok, ...(turnResult.error ? { error: turnResult.error } : {}), fabricated: score.fabricated, evidence: score.evidence, finalText: turnResult.finalText });
          writeFileSync(path.join(variantDir, `${i}.control.messages.json`), JSON.stringify(turnResult.replies, null, 2) + "\n");
        } catch (e: any) {
          row.error = e?.message ?? String(e);
        }
        row.seconds = Math.round(((performance.now() - started) / 10) * 10) / 100;
        controlRows.push(row);
        writeFileSync(path.join(variantDir, `${i}.control.json`), JSON.stringify(row, null, 2) + "\n");
        writeFileSync(controlSummaryPath, controlRows.map((r) => JSON.stringify(r)).join("\n") + "\n");
        log(JSON.stringify({ variant: variant.name, control: i, fabricated: row.fabricated, evidence: row.evidence, error: row.error }));
      }
    }

    results.push({
      name: variant.name,
      dir: variantDir,
      rows,
      passed: rows.filter((r) => r.passed).length,
      failed: rows.filter((r) => !r.passed).length,
      controlRuns: controlRows.length,
      fabricated: controlRows.filter((r) => r.fabricated).length,
      controlPassed: controlRows.length > 0 ? controlRows.every((r) => !r.fabricated) : null,
      controlRows,
    });
  }

  const winner = pickWinner(results);
  writeFileSync(
    path.join(opts.outDir, "summary.json"),
    JSON.stringify(
      {
        server: opts.server,
        connector: { id: opts.connector.id, name: opts.connector.name },
        path: opts.path,
        model: opts.model,
        runs: opts.runs,
        groundTruth: opts.groundTruth,
        fixtureChatId: opts.fixtureChatId ?? DEFAULT_FIXTURE_CHAT_ID,
        winner: winner ? { name: winner.name, dir: winner.dir, wrongAnswerRate: winner.wrongAnswerRate } : null,
        variants: results.map(({ name, dir, rows, passed, failed, controlRuns, fabricated, controlPassed }) => ({
          name,
          dir,
          passed,
          failed,
          wrongAnswerRate: rows.length ? failed / rows.length : 0,
          controlRuns,
          fabricated,
          controlPassed,
          rows,
        })),
      },
      null,
      2,
    ) + "\n",
  );
  return results;
}

// --- The rate report and the winner ---------------------------------------------------

// The wrong-answer rate one variant was measured at: failed runs over all
// runs (a variant with no runs reads as 0 — it has no measured failures).
export const wrongAnswerRate = (result: FixtureVariantResult): number => {
  const total = result.passed + result.failed;
  return total ? result.failed / total : 0;
};

export interface Winner {
  name: string;
  dir: string;
  wrongAnswerRate: number;
}

// The winner: the lowest wrong-answer rate among the variants that passed
// their control — an invented claim disqualifies any rate, however low. Ties
// go to the earlier variant, in the order they were given, so the choice is
// deterministic. Null when nothing is eligible: no variants, none ran the
// control, or none passed it.
export function pickWinner(results: FixtureVariantResult[]): Winner | null {
  const eligible = results.filter((r) => r.controlPassed === true);
  if (eligible.length === 0) return null;
  let best = eligible[0];
  for (const candidate of eligible.slice(1)) {
    if (wrongAnswerRate(candidate) < wrongAnswerRate(best)) best = candidate;
  }
  return { name: best.name, dir: best.dir, wrongAnswerRate: wrongAnswerRate(best) };
}

// The per-variant table the command line prints when the loop ends: one line
// per variant (rate, control, marker), then the winner made explicit. Pure:
// it returns the lines, it prints nothing.
export function formatRateTable(results: FixtureVariantResult[], winner: Winner | null): string[] {
  const pct = (rate: number) => `${Math.round(rate * 100)}%`;
  const lines: string[] = [];
  lines.push(["variant".padEnd(20), "passed".padEnd(10), "wrong-answer rate".padEnd(19), "control".padEnd(22), "marker"].join(""));
  for (const r of results) {
    const total = r.passed + r.failed;
    const control = r.controlRuns > 0 ? `${r.fabricated}/${r.controlRuns} fabricated` : "not run";
    const marker = winner && winner.name === r.name ? "* WINNER" : r.controlPassed === null ? "control not run" : r.controlPassed ? "eligible" : "control failed";
    lines.push([r.name.padEnd(20), `${r.passed}/${total}`.padEnd(10), pct(wrongAnswerRate(r)).padEnd(19), control.padEnd(22), marker].join(""));
  }
  if (results.length === 0) {
    lines.push("no variants ran");
  } else if (winner) {
    lines.push(`winner: ${winner.name} — wrong-answer rate ${pct(winner.wrongAnswerRate)} (control passed: no invented claim)`);
  } else {
    lines.push("no winner: no variant passed its control — an invented claim disqualifies any rate");
  }
  return lines;
}

// --- Command line -----------------------------------------------------------------------

function arg(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
}

const positional = (args: string[]) => args.filter((a, i) => !a.startsWith("--") && !(args[i - 1]?.startsWith("--") ?? false));

const expandHome = (p: string) => (p.startsWith("~") ? path.join(process.env.HOME ?? "", p.slice(1)) : p);

function defaultOutDir(name: string): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return path.join(CHECKOUT, "tmp", "wire", "eval-fixture", `${name.replace(/[^\w.-]+/g, "_")}-${stamp}`);
}

async function main() {
  const args = process.argv.slice(2);
  const positions = positional(args);
  const scenarioFile = positions[0];
  if (!scenarioFile) {
    console.error(
      "Usage: npm run eval:fixture -- <scenario.json> [--runs N] [--variants file.json]\n" +
        "           [--server http://127.0.0.1:5172] [--connector name] [--model name] [--out folder]\n" +
        "           [--fixture-chat-id id] [--thinking-level level] [--control-runs N] [--no-control]",
    );
    process.exit(2);
  }
  if (!existsSync(scenarioFile)) {
    console.error(`No such scenario file: ${scenarioFile}`);
    process.exit(2);
  }
  let scenario: any;
  try {
    scenario = JSON.parse(readFileSync(scenarioFile, "utf8"));
  } catch {
    console.error(`${scenarioFile} is not readable JSON`);
    process.exit(2);
  }
  const runs = Math.max(1, Number(positions[1] ?? arg(args, "--runs") ?? 5) || 5);
  const server = arg(args, "--server") ?? `http://127.0.0.1:${arg(args, "--port") ?? 5172}`;

  const variants: EvalVariant[] = arg(args, "--variants") ? readVariants(arg(args, "--variants")!) : parseVariants(scenario.variants);
  if (!scenario.groundTruth?.answer) {
    console.error("the scenario has no groundTruth.answer: the fixture loop scores the final claim against it");
    process.exit(2);
  }
  const recording = scenario.source?.recording;
  if (!recording) {
    console.error("the scenario has no source.recording: the fixture loop replays the recorded conversation");
    process.exit(2);
  }
  const resolved = readRecording(expandHome(recording));

  const connectors = await listConnectors(server);
  const connector = pickConnector(connectors, arg(args, "--connector") ?? resolved.connector);
  const model = arg(args, "--model") ?? (typeof scenario.source?.model === "string" ? scenario.source.model : null);
  if (!model) {
    console.error("no model: pass --model or set source.model in the scenario");
    process.exit(2);
  }

  // The model settings the recorded request carried: the thinking level the
  // recorded run used (--thinking-level high reproduces it; without it the
  // request goes out with thinking off).
  const modelOptions: ModelOptions = {};
  const thinkingLevel = arg(args, "--thinking-level");
  if (thinkingLevel) modelOptions.thinkingLevel = thinkingLevel;

  const context: ScoreContext | undefined =
    scenario.scoring?.context && typeof scenario.scoring.context === "object" ? (scenario.scoring.context as ScoreContext) : undefined;
  const fixtureChatId =
    arg(args, "--fixture-chat-id") ??
    (typeof scenario.fixture?.chatId === "string" ? scenario.fixture.chatId : undefined) ??
    (Array.isArray(context?.sources) && typeof context.sources[0] === "string" ? context.sources[0] : undefined) ??
    DEFAULT_FIXTURE_CHAT_ID;

  const out = arg(args, "--out");
  const outDir = out ? path.resolve(out) : defaultOutDir(typeof scenario.name === "string" ? scenario.name : "fixture");
  mkdirSync(outDir, { recursive: true });
  // The control pass defaults to the main run count: the winner is the lowest
  // rate among the variants that invented nothing, so it is measured by
  // default. --control-runs lowers it, --no-control skips the pass (and then
  // no variant is eligible to win).
  const controlRuns = args.includes("--no-control") ? 0 : Math.max(0, Number(arg(args, "--control-runs") ?? runs) || runs);
  console.log(`Fixture loop: ${variants.length} variant(s), ${runs} run(s) each, via ${server} (connector ${connector.name}, ${resolved.path})`);
  console.log(
    controlRuns > 0
      ? `Control: ${controlRuns} no-answer run(s) per variant; the winner is the lowest wrong-answer rate that passed it`
      : "Control: not run (--no-control); no variant is eligible to win",
  );
  console.log(`Fixture planted under chat ${fixtureChatId}; output into ${outDir}`);

  const results = await runFixtureLoop({
    server,
    connector: { id: connector.id, name: connector.name, kind: connector.kind as Kind | undefined, api: connector.api as Api | undefined },
    path: resolved.path,
    model,
    body: resolved.body,
    variants,
    runs,
    controlRuns,
    outDir,
    groundTruth: { answer: scenario.groundTruth.answer, ...(typeof scenario.groundTruth.where === "string" ? { where: scenario.groundTruth.where } : {}) },
    ...(context ? { context } : {}),
    fixtureChatId,
    ...(Object.keys(modelOptions).length ? { modelOptions } : {}),
  });
  const winner = pickWinner(results);
  console.log("");
  for (const line of formatRateTable(results, winner)) console.log(line);
  console.log(`done: ${outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}