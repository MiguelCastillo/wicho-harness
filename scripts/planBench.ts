// Plan bench: a short chat, a plan with three steps and their checks, and a chat
// turn after it, sent the way the app sends them (see planScenario.ts), one
// request each, against a llama.cpp server. For every request it records what
// thinking and effort the connector chose and how much of the prompt the server
// reused. Replies are capped at one token: what is measured is the prompt, and
// the replies the app would keep are not in the next prompt anyway.
//
//   npm run bench:plan -- <connector id> <model id> [--base http://127.0.0.1:5172] [--policy mixed|on|off] [--effort level] [--system-chars n] [--label name]
//
// --effort <level>: asks the llama connector for that reasoning effort (sent only when the
// model's template lists it). Left out: the app's default (medium when listed, otherwise
// nothing). For the old behaviour (nothing sent, the model's own xhigh) pass --effort xhigh.
// --policy mixed (default): what the app does (with Think on, every request of a reply thinks, planning included; background requests never).
//   The name is from when thinking went off after a tool result; older result files called "mixed" measured that.
// --policy on: every request thinks, planning included; now the same requests as mixed.
// --policy off: thinking never on.
// Saves tmp/bench-results/plan-<policy>-effort-<level>-<date>.json.
import { execSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { planRequests } from "./planScenario.ts";
import { effortLabel, settingOf, thinkFields, type ThinkMode } from "./thinkMode.ts";
import { readProps } from "../shared/connections/index.ts";
import type { Capabilities } from "../shared/types/index.ts";

const args = process.argv.slice(2);
const take = (flag: string) => {
  const at = args.indexOf(flag);
  return at >= 0 ? args.splice(at, 2)[1] : undefined;
};
const base = take("--base") ?? "http://127.0.0.1:5172";
const policy = take("--policy") ?? "mixed";
const effortArg = take("--effort");
const systemChars = Number(take("--system-chars") ?? 24000);
const labelArg = take("--label");
const [connectorId, model] = args;
const think: ThinkMode | null = policy === "mixed" ? "app" : policy === "on" ? "on" : policy === "off" ? "off" : null;
if (!connectorId || !model || !think) {
  console.error("Usage: npm run bench:plan -- <connector id> <model id> [--base <url>] [--policy mixed|on|off] [--effort <level>] [--system-chars <n>] [--label <name>]");
  process.exit(2);
}
const route = `${base}/api/c/${connectorId}`;
let caps: Capabilities | undefined;

async function json(path: string) {
  const res = await fetch(route + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

interface Row {
  segment: string;
  label: string;
  kind: string;
  round: number;
  thinking: boolean | null;
  effort: string | null;
  sent: number | null;
  cache_n: number | null;
  prompt_n: number | null;
  prompt_ms: number | null;
  total_ms: number;
  retried: boolean;
}

async function once(body: unknown) {
  const res = await fetch(`${route}/v1/chat/completions`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`chat/completions: ${res.status} ${(await res.text()).slice(0, 200)}`);
  let timings: any = null;
  const decoder = new TextDecoder();
  let buf = "";
  for await (const part of res.body as any) {
    buf += decoder.decode(part, { stream: true });
    let nl: number;
    while ((nl = buf.indexOf("\n")) >= 0) {
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.startsWith("data:") && !line.includes("[DONE]")) {
        const chunk = JSON.parse(line.slice(5));
        if (chunk.timings) timings = chunk.timings;
      }
    }
  }
  return timings;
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
  const runId = randomUUID();
  console.log(`Policy ${policy}, effort ${effortLabel(effortArg)}, system prompt about ${systemChars} characters. Run id ${runId}`);

  const rows: Row[] = [];
  for (const r of planRequests(runId, systemChars)) {
    const fields = thinkFields(think!, r.round, effortArg, caps, r.kind);
    const body = { model, stream: true, messages: r.messages, max_tokens: 1, cache_prompt: true, ...fields, tools: r.tools };
    const started = performance.now();
    let retried = false;
    let timings: any;
    try {
      timings = await once(body);
    } catch (e: any) {
      // The model server sometimes drops a connection before it answers; one retry, marked in the result.
      retried = true;
      timings = await once(body);
    }
    const num = (v: unknown) => (typeof v === "number" ? v : null);
    const cache_n = num(timings?.cache_n);
    const prompt_n = num(timings?.prompt_n);
    const s = settingOf(fields);
    const row: Row = {
      segment: r.segment, label: r.label, kind: r.kind, round: r.round, ...s,
      sent: cache_n === null && prompt_n === null ? null : (cache_n ?? 0) + (prompt_n ?? 0),
      cache_n, prompt_n, prompt_ms: num(timings?.prompt_ms), total_ms: Math.round(performance.now() - started), retried,
    };
    rows.push(row);
    const set = row.thinking === null ? "think ?" : `think ${row.thinking ? "on" : "off"}${row.effort ? ` ${row.effort}` : ""}`;
    console.log(`${r.label.padEnd(28)} (${set}): sent ${row.sent}, cached ${row.cache_n}, fresh ${row.prompt_n}, prompt ${row.prompt_ms === null ? "?" : Math.round(row.prompt_ms)} ms${retried ? "  [retried]" : ""}`);
  }
  const sum = (k: "sent" | "cache_n" | "prompt_n" | "prompt_ms") => rows.reduce((a, r) => a + (r[k] ?? 0), 0);
  const totals = { requests: rows.length, sent: sum("sent"), cached: sum("cache_n"), fresh: sum("prompt_n"), prompt_ms: Math.round(sum("prompt_ms")) };
  console.log(`\nTotals: sent ${totals.sent}, cached ${totals.cached}, fresh ${totals.fresh}, prompt time ${totals.prompt_ms} ms`);

  const date = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  mkdirSync("tmp/bench-results", { recursive: true });
  const file = `tmp/bench-results/plan-${policy}-effort-${effortLabel(effortArg)}-${date}.json`;
  const git = (a: string) => {
    try {
      return execSync(`git ${a}`, { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
    } catch {
      return null;
    }
  };
  writeFileSync(file, JSON.stringify({ label: labelArg ?? `plan-${policy}-effort-${effortLabel(effortArg)}`, policy, effort: effortLabel(effortArg), systemChars, date: new Date().toISOString(), code: { commit: git("rev-parse --short HEAD"), branch: git("branch --show-current") }, base, connectorId, model, runId, build_info: props?.build_info ?? null, totals, requests: rows }, null, 2));
  console.log(`Saved ${file}`);
}

main().catch((e) => {
  console.error(`Bench failed: ${e.message}`);
  process.exit(1);
});
