// Scripted bench: a pre-written conversation (no model-written text in the
// history) sent one request per point where the app would ask the model. By
// default the model writes its normal reply (capped by --max-tokens, default
// 1000); --max-tokens 1 gives the old one-token requests. Every run starts
// cold: a unique run id is the first line of the system prompt.
//
//   npm run bench:scripted -- <connector id> <model id> <on|off> [--base http://127.0.0.1:5172] [--label name] [--think app|on|off] [--effort level] [--max-tokens n]
//
// --effort <level>: asks the llama connector for that reasoning effort (sent only when the
// model's template lists it). Left out: the app's default (medium when listed, otherwise
// nothing). For the old behaviour (nothing sent, the model's own xhigh) pass --effort xhigh.
// --think app (default): the thinking setting the app sends (on at round 0, off after).
// --think on / off: that value on every request.
//
// Mode "off": earlier reasoning is not sent back. Mode "on": it is.
// Saves tmp/bench-results/scripted-<mode>-<date>.json and prints a short report.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { scriptedRequests, TOOLS } from "./scriptedConversation.ts";
import { effortLabel, isThinkMode, settingOf, thinkFields } from "./thinkMode.ts";
import { readProps } from "../shared/connections/index.ts";
import type { Capabilities } from "../shared/connections/types.ts";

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
const take = (flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const base = take("--base") ?? "http://127.0.0.1:5172";
const labelArg = take("--label");
const thinkArg = take("--think") ?? "app";
const effortArg = take("--effort");
const maxTokens = Number(take("--max-tokens") ?? 1000);
const [connectorId, model, mode] = args;
if (!connectorId || !model || (mode !== "on" && mode !== "off") || !isThinkMode(thinkArg)) {
  console.error("Usage: npm run bench:scripted -- <connector id> <model id> <on|off> [--base <url>] [--label <name>] [--think app|on|off] [--effort <level>] [--max-tokens <n>]");
  process.exit(2);
}
const think = thinkArg;
const label = labelArg ?? `scripted-${mode}-effort-${effortLabel(effortArg)}`;
let caps: Capabilities | undefined;
const route = `${base}/api/c/${connectorId}`;

async function json(path: string) {
  const res = await fetch(route + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

interface Row {
  turn: number;
  step: string;
  thinking: boolean | null;
  effort: string | null;
  cache_n: number | null;
  prompt_n: number | null;
  reply_n: number | null;
  sent: number | null;
  first_token_ms: number | null;
  total_ms: number;
  finish_reason: string | null;
}

async function send(messages: unknown[], round: number): Promise<Omit<Row, "turn" | "step">> {
  const fields = thinkFields(think, round, effortArg, caps);
  const body = { model, stream: true, messages, max_tokens: maxTokens, cache_prompt: true, ...fields, tools: TOOLS };
  const started = performance.now();
  const res = await fetch(`${route}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`chat/completions: ${res.status} ${(await res.text()).slice(0, 300)}`);
  let first: number | null = null;
  let finish: string | null = null;
  let timings: any = null;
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
      if (d && (d.content || d.reasoning_content || d.tool_calls) && first === null) first = performance.now() - started;
    }
  }
  const total = performance.now() - started;
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const setting = settingOf(fields);
  const cache_n = num(timings?.cache_n);
  const prompt_n = num(timings?.prompt_n);
  return {
    ...setting,
    cache_n,
    prompt_n,
    reply_n: num(timings?.predicted_n),
    sent: cache_n === null && prompt_n === null ? null : (cache_n ?? 0) + (prompt_n ?? 0),
    first_token_ms: first === null ? null : Math.round(first),
    total_ms: Math.round(total),
    finish_reason: finish,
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
  const nCtx = props?.default_generation_settings?.n_ctx ?? null;
  const ctxArg = entry.status?.args?.indexOf("--ctx-size");
  const ctxSize = nCtx || (ctxArg >= 0 ? Number(entry.status.args[ctxArg + 1]) : null);

  const sentThinking = mode === "on";
  const runId = randomUUID();
  console.log(`Think ${think}. Mode ${mode}: reasoning ${sentThinking ? "is" : "is not"} sent back. Run id ${runId}`);

  const rows: Row[] = [];
  for (const r of scriptedRequests(runId, sentThinking)) {
    const row = { turn: r.turn, step: r.step, ...(await send(r.messages, r.round)) };
    rows.push(row);
    const f = (v: number | null) => (v === null ? "unknown" : String(v));
    const setting = row.thinking === null ? "think ?" : `think ${row.thinking ? "on" : "off"}${row.effort ? ` ${row.effort}` : ""}`;
    console.log(`turn ${row.turn}, ${row.step} (${setting}): sent ${f(row.sent)}, cached ${f(row.cache_n)}, fresh ${f(row.prompt_n)}, reply ${f(row.reply_n)} tokens, ${row.total_ms} ms`);
  }

  const sum = (k: "sent" | "cache_n" | "prompt_n") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const totals = { requests: rows.length, sent: sum("sent"), cached: sum("cache_n"), fresh: sum("prompt_n") };
  console.log(`\nTotals: sent ${totals.sent}, cached ${totals.cached}, fresh ${totals.fresh}`);

  const date = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  mkdirSync("tmp/bench-results", { recursive: true });
  const file = `tmp/bench-results/scripted-${mode}-effort-${effortLabel(effortArg)}-${date}.json`;
  writeFileSync(
    file,
    JSON.stringify({ label, mode, think, effort: effortLabel(effortArg), maxTokens, date: new Date().toISOString(), code: codeVersion(), sentThinking, base, connectorId, model, runId, build_info: props?.build_info ?? null, context_size: ctxSize, totals, requests: rows }, null, 2),
  );
  console.log(`Saved ${file}`);
}

main().catch((e) => {
  console.error(`Bench failed: ${e.message}`);
  process.exit(1);
});
