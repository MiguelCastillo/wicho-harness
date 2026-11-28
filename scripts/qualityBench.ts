// Quality bench: does sending the model's earlier thinking back change how
// correct its answers are? Two probes (see qualityProbes.ts), each run in mode
// "on" (thinking sent back) or "off", through the app's own route, message
// conversion and llama request fields.
//
//   npm run bench:quality -- <connector id> <model id> <probe A|B|C|D|E> <mode on|off> <trials> [--think on|app] [--effort level] [--base url] [--label name]
//
// --think app (default): the app's rule (thinking on at round 0, off after tool
// results). --think on: enable_thinking true on every request.
// --effort <level>: asks the llama connector for that reasoning effort; it sends it
// only when the model's template lists it. Left out: the app's default (medium when
// the template lists it, otherwise nothing). To measure the old behaviour (no effort
// sent, the model's own xhigh) pass --effort xhigh: the prompt is identical.
// Probes: A secret animal, B lookup chain, C binary search with a tool, D two secrets, E long arithmetic (the hard one).
//
// Prints one line per trial and saves tmp/bench-results/quality-<probe>-<think>-<mode>-<date>.json.
// Trials lost to a dropped connection (502 / socket error) or a server 500 about
// a cut-off tool call are rerun and counted in "reruns".
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { buildWireMessages } from "./benchMessages.ts";
import { effortLabel, isThinkMode, thinkFields } from "./thinkMode.ts";
import { readProps } from "../shared/connections/index.ts";
import type { Capabilities } from "../shared/connections/types.ts";
import type { ChatMessage } from "../shared/api.ts";
import {
  CHAIN_PROMPT,
  CHAIN_TOOLS,
  QUESTIONS,
  SEARCH_PROMPT,
  SEARCH_TOOLS,
  TWO_FINAL,
  TWO_QUESTIONS,
  TWO_START,
  openBoxResult,
  randomTarget,
  scoreSearch,
  scoreTwoSecrets,
  SECRET_FINAL,
  SECRET_START,
  lookupResult,
  makeArithmetic,
  scoreArithmetic,
  randomValue,
  scoreChain,
  scoreSecret,
} from "./qualityProbes.ts";

function codeVersion() {
  const git = (a: string) => {
    try {
      return execSync(`git ${a}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  const status = git("status --porcelain --untracked-files=no");
  return { commit: git("rev-parse --short HEAD"), branch: git("branch --show-current"), uncommitted: status === null ? null : status.length > 0 };
}

const args = process.argv.slice(2);
const take = (flag: string, fallback: string | null) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : fallback;
};
const base = take("--base", "http://127.0.0.1:5172")!;
const labelArg = take("--label", null);
const thinkArg = take("--think", "app")!;
const effortArg = take("--effort", null) ?? undefined;
const [connectorId, model, probeArg, mode, trialsArg] = args;
const probe = (probeArg ?? "").toUpperCase();
const trials = Number(trialsArg);
if (!connectorId || !model || !["A", "B", "C", "D", "E"].includes(probe) || !["on", "off"].includes(mode ?? "") || !(trials >= 1) || !isThinkMode(thinkArg) || thinkArg === "off") {
  console.error("Usage: npm run bench:quality -- <connector id> <model id> <probe A|B|C|D|E> <mode on|off> <trials> [--think on|app] [--effort <level>] [--base <url>] [--label <name>]");
  process.exit(2);
}
const sendThinking = mode === "on";
const think = thinkArg as "on" | "app";
const label = labelArg ?? `quality-${probe}-${think}-${mode}-effort-${effortLabel(effortArg)}`;
let caps: Capabilities | undefined;
const route = `${base}/api/c/${connectorId}`;
const MAX_TOKENS = 3000;

async function json(path: string) {
  const res = await fetch(route + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

interface Call {
  reply: ChatMessage;
  predicted: number;
  sent: number;
  ms: number;
  finish: string | null;
}

// What one trial's requests carried and cost; reset at the start of every attempt.
const fresh = () => ({ kwargs: [] as unknown[], cachedTokens: 0, freshTokens: 0, reasoningChars: 0, reasoningMessagesInLastRequest: 0 });
let stat = fresh();

// An error worth a rerun: a dropped connection or a server 500 about parsing a cut-off tool call.
class Retryable extends Error {}

async function request(messages: ChatMessage[], round: number, tools?: unknown[]): Promise<Call> {
  const fields = thinkFields(think, round, effortArg, caps);
  const wireMessages = buildWireMessages(messages, sendThinking);
  stat.kwargs.push((fields as any).chat_template_kwargs ?? null);
  stat.reasoningMessagesInLastRequest = wireMessages.filter((m: any) => m.role === "assistant" && typeof m.reasoning_content === "string" && m.reasoning_content.length > 0).length;
  const body = {
    model,
    stream: true,
    messages: wireMessages,
    max_tokens: MAX_TOKENS,
    cache_prompt: true,
    ...fields,
    ...(tools ? { tools } : {}),
  };
  const started = performance.now();
  let content = "";
  let reasoning = "";
  let finish: string | null = null;
  let timings: any = null;
  const calls: { id: string; name: string; arguments: string }[] = [];
  try {
    const res = await fetch(`${route}/v1/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const text = (await res.text()).slice(0, 300);
      const msg = `chat/completions: ${res.status} ${text}`;
      if (res.status === 502 || (res.status === 500 && /pars/i.test(text))) throw new Retryable(msg);
      throw new Error(msg);
    }
    const decoder = new TextDecoder();
    let buf = "";
    for await (const part of res.body as any) {
      buf += decoder.decode(part, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (!line.startsWith("data:") || line.includes("[DONE]")) continue;
        const chunk = JSON.parse(line.slice(5));
        if (chunk.timings) timings = chunk.timings;
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) finish = choice.finish_reason;
        const d = choice?.delta;
        if (!d) continue;
        content += d.content ?? "";
        reasoning += d.reasoning_content ?? "";
        for (const f of d.tool_calls ?? []) {
          const c = (calls[f.index ?? 0] ??= { id: "", name: "", arguments: "" });
          if (f.id) c.id = f.id;
          if (f.function?.name) c.name += f.function.name;
          if (f.function?.arguments) c.arguments += f.function.arguments;
        }
      }
    }
  } catch (e: any) {
    if (e instanceof Retryable) throw e;
    const code = e?.cause?.code ?? e?.code;
    if (code === "UND_ERR_SOCKET" || code === "ECONNRESET") throw new Retryable(`connection error ${code}`);
    throw e;
  }
  const t = timings ?? {};
  const n = (v: unknown) => (typeof v === "number" ? v : 0);
  const reply: ChatMessage = {
    role: "assistant",
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(calls.length ? { toolCalls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` })) } : {}),
  };
  stat.cachedTokens += n(t.cache_n);
  stat.freshTokens += n(t.prompt_n);
  stat.reasoningChars += reasoning.length;
  return { reply, predicted: n(t.predicted_n), sent: n(t.cache_n) + n(t.prompt_n), ms: Math.round(performance.now() - started), finish };
}

type Body = Omit<Trial, "trial" | "think" | "mode" | "sendBack" | "probe" | "chat_template_kwargs_per_request" | "reasoning_messages_in_last_request" | "reasoning_chars" | "cache_n_sum" | "prompt_n_sum">;

interface Trial {
  trial: number;
  think: string;
  mode: string;
  sendBack: boolean;
  chat_template_kwargs_per_request: unknown[];
  reasoning_messages_in_last_request: number;
  reasoning_chars: number;
  cache_n_sum: number;
  prompt_n_sum: number;
  probe: string;
  success: boolean;
  failure: string | null;
  details: Record<string, unknown>;
  generated_tokens: number;
  wall_ms: number;
  prompt_tokens_sent: number;
  requests: number;
  replies: string[];
}

async function trialA(): Promise<Body> {
  const history: ChatMessage[] = [];
  const replies: string[] = [];
  let tokens = 0, ms = 0, sent = 0, requests = 0, cutOff = false;
  const turn = async (user: string) => {
    history.push({ role: "user", content: user });
    const c = await request(history, 0);
    history.push(c.reply);
    replies.push(c.reply.content);
    tokens += c.predicted; ms += c.ms; sent += c.sent; requests++;
    if (c.finish === "length") cutOff = true;
  };
  await turn(SECRET_START);
  for (const q of QUESTIONS) await turn(q.text);
  await turn(SECRET_FINAL);
  const s = scoreSecret(replies.slice(1, 1 + QUESTIONS.length), replies[replies.length - 1], cutOff);
  const { success, failure, ...details } = s;
  return { success, failure, details: { ...details, ready_reply: replies[0] }, generated_tokens: tokens, wall_ms: ms, prompt_tokens_sent: sent, requests, replies };
}

async function trialB(): Promise<Body> {
  const value = randomValue();
  const history: ChatMessage[] = [{ role: "user", content: CHAIN_PROMPT }];
  const replies: string[] = [];
  let tokens = 0, ms = 0, sent = 0, requests = 0, toolCalls = 0, cutOff = false, ranOut = false;
  for (let round = 0; ; round++) {
    if (round > 10) { ranOut = true; break; }
    const c = await request(history, round, CHAIN_TOOLS);
    history.push(c.reply);
    replies.push(c.reply.content);
    tokens += c.predicted; ms += c.ms; sent += c.sent; requests++;
    if (c.finish === "length") { cutOff = true; break; }
    if (!c.reply.toolCalls?.length) break;
    for (const call of c.reply.toolCalls) {
      toolCalls++;
      history.push({ role: "tool", content: lookupResult(call.arguments, value), toolCallId: call.id });
    }
  }
  const s = scoreChain(replies[replies.length - 1] ?? "", value, cutOff);
  const failure = ranOut ? "too many requests" : s.failure;
  return {
    success: s.success && !ranOut,
    failure,
    details: { value, numbers: s.numbers, used_decoy: s.usedDecoy, tool_calls: toolCalls },
    generated_tokens: tokens, wall_ms: ms, prompt_tokens_sent: sent, requests, replies,
  };
}

async function trialC(): Promise<Body> {
  const target = randomTarget();
  const history: ChatMessage[] = [{ role: "user", content: SEARCH_PROMPT }];
  const replies: string[] = [];
  let tokens = 0, ms = 0, sent = 0, requests = 0, toolCalls = 0, cutOff = false, ranOut = false;
  for (let round = 0; ; round++) {
    if (round > 20) { ranOut = true; break; }
    const c = await request(history, round, SEARCH_TOOLS);
    history.push(c.reply);
    replies.push(c.reply.content);
    tokens += c.predicted; ms += c.ms; sent += c.sent; requests++;
    if (c.finish === "length") { cutOff = true; break; }
    if (!c.reply.toolCalls?.length) break;
    for (const call of c.reply.toolCalls) {
      toolCalls++;
      history.push({ role: "tool", content: openBoxResult(call.arguments, target), toolCallId: call.id });
    }
  }
  const s = scoreSearch(replies[replies.length - 1] ?? "", target, toolCalls, cutOff);
  return {
    success: s.success && !ranOut,
    failure: ranOut ? "too many requests" : s.failure,
    details: { target, numbers: s.numbers, tool_calls: toolCalls },
    generated_tokens: tokens, wall_ms: ms, prompt_tokens_sent: sent, requests, replies,
  };
}

async function trialD(): Promise<Body> {
  const history: ChatMessage[] = [];
  const replies: string[] = [];
  let tokens = 0, ms = 0, sent = 0, requests = 0, cutOff = false;
  const turn = async (user: string) => {
    history.push({ role: "user", content: user });
    const c = await request(history, 0);
    history.push(c.reply);
    replies.push(c.reply.content);
    tokens += c.predicted; ms += c.ms; sent += c.sent; requests++;
    if (c.finish === "length") cutOff = true;
  };
  await turn(TWO_START);
  for (const q of TWO_QUESTIONS) await turn(q.text);
  await turn(TWO_FINAL);
  const s = scoreTwoSecrets(replies.slice(1, 1 + TWO_QUESTIONS.length), replies[replies.length - 1], cutOff);
  const { success, failure, ...details } = s;
  return { success, failure, details: { ...details, ready_reply: replies[0] }, generated_tokens: tokens, wall_ms: ms, prompt_tokens_sent: sent, requests, replies };
}

async function trialE(): Promise<Body> {
  const { prompt, answer } = makeArithmetic();
  const c = await request([{ role: "user", content: prompt }], 0);
  const cutOff = c.finish === "length";
  const s = scoreArithmetic(c.reply.content, answer, cutOff);
  return {
    success: s.success,
    failure: s.failure,
    details: { answer, numbers: s.numbers, reasoning_chars: c.reply.reasoning?.length ?? 0 },
    generated_tokens: c.predicted, wall_ms: c.ms, prompt_tokens_sent: c.sent, requests: 1, replies: [c.reply.content],
  };
}

async function main() {
  const list = await json("/v1/models").catch((e) => {
    console.error(`Could not reach the connector at ${route}: ${e.message}`);
    process.exit(1);
  });
  const entry = list.data?.find((m: any) => m.id === model);
  if (!entry) {
    console.error(`Model "${model}" is not in that connector's list. Check the id.`);
    process.exit(1);
  }
  if (entry.status && entry.status.value !== "loaded") {
    console.error(`Model "${model}" is "${entry.status.value}", not loaded. Load it first; the bench never loads a model.`);
    process.exit(1);
  }
  const props = await json(`/props?model=${encodeURIComponent(model)}&autoload=false`).catch(() => ({}));
  caps = readProps(props);
  if (effortArg && !caps.template?.effortLevels?.includes(effortArg)) console.log(`Note: the model's template does not list effort "${effortArg}", so the connector sends none.`);
  const nCtx = props?.default_generation_settings?.n_ctx ?? null;
  const ctxArg = entry.status?.args?.indexOf("--ctx-size");
  const ctxSize = nCtx || (ctxArg >= 0 ? Number(entry.status.args[ctxArg + 1]) : null);

  const records: Trial[] = [];
  const reruns: { trial: number; error: string }[] = [];
  for (let i = 1; i <= trials; i++) {
    for (let attempt = 0; ; attempt++) {
      try {
        stat = fresh();
        const r = await ({ A: trialA, B: trialB, C: trialC, D: trialD, E: trialE } as Record<string, () => Promise<Body>>)[probe]();
        const rec: Trial = {
          trial: i, think, mode, sendBack: sendThinking, probe,
          chat_template_kwargs_per_request: stat.kwargs,
          reasoning_messages_in_last_request: stat.reasoningMessagesInLastRequest,
          reasoning_chars: stat.reasoningChars,
          cache_n_sum: stat.cachedTokens,
          prompt_n_sum: stat.freshTokens,
          ...r,
        };
        records.push(rec);
        console.log(`trial ${i}/${trials} think ${think} mode ${mode}: ${r.success ? "success" : `FAILED (${r.failure})`}  tokens ${r.generated_tokens}  sent ${r.prompt_tokens_sent}  ${(r.wall_ms / 1000).toFixed(1)} s`);
        break;
      } catch (e: any) {
        if (!(e instanceof Retryable) || attempt >= 5) throw e;
        reruns.push({ trial: i, error: e.message });
        console.log(`trial ${i}/${trials}: lost (${e.message}); rerunning`);
      }
    }
  }

  const ok = records.filter((r) => r.success).length;
  const avg = (k: "generated_tokens" | "wall_ms" | "prompt_tokens_sent") => Math.round(records.reduce((a, r) => a + r[k], 0) / records.length);
  const summary = { successes: ok, trials: records.length, reruns: reruns.length, avg_generated_tokens: avg("generated_tokens"), avg_prompt_tokens_sent: avg("prompt_tokens_sent"), avg_wall_ms: avg("wall_ms") };
  console.log(`\nProbe ${probe}, think ${think}, mode ${mode}: ${ok} of ${records.length} succeeded, ${reruns.length} reruns`);
  console.log(`  average per trial: ${summary.avg_generated_tokens} generated tokens, ${summary.avg_prompt_tokens_sent} prompt tokens sent, ${(summary.avg_wall_ms / 1000).toFixed(1)} s`);

  const date = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  mkdirSync("tmp/bench-results", { recursive: true });
  const file = `tmp/bench-results/quality-${probe}-${think}-${mode}-effort-${effortLabel(effortArg)}-${date}.json`;
  writeFileSync(
    file,
    JSON.stringify({ label, date: new Date().toISOString(), code: codeVersion(), probe, think, effort: effortLabel(effortArg), mode, base, connectorId, model, max_tokens: MAX_TOKENS, build_info: props?.build_info ?? null, context_size: ctxSize, summary, reruns, trials: records }, null, 2),
  );
  console.log(`Saved ${file}`);
}

main().catch((e) => {
  console.error(`Bench failed: ${e.message}`);
  process.exit(1);
});
