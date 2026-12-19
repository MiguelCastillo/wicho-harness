// Template bench: a fixed 6-turn conversation (turns 2 and 5 call a tool) sent
// through the app's own route and its own message conversion (toWire) and its own
// llama request fields, so the numbers are what the app really costs.
//
//   npm run bench:template -- <connector id> <model id> <label> [--base http://127.0.0.1:5172]
//
// Prints one line per request and saves tmp/bench-results/<label>-<date>.json.
// Compare runs by label; run with nothing else using the model, because another
// chat takes the slot and wipes the cache.
import { execSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { benchSendsThinking, buildWireMessages, capabilitiesFromProps } from "./benchMessages.ts";
import { connection } from "../shared/connections/index.ts";
import type { ChatMessage } from "../shared/types/index.ts";

// Which code the run measured: the commit and branch of the checkout the
// script runs from (it builds the messages), and whether it had uncommitted
// changes. Unknown stays null.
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
const baseAt = args.indexOf("--base");
const base = baseAt >= 0 ? args.splice(baseAt, 2)[1] : "http://127.0.0.1:5172";
const [connectorId, model, label] = args;
if (!connectorId || !model || !label) {
  console.error("Usage: npm run bench:template -- <connector id> <model id> <label> [--base <url>]");
  process.exit(2);
}
const route = `${base}/api/c/${connectorId}`;

// The same prompts every run. Turns 2 and 5 carry a tool call.
const SYSTEM = "You are a concise assistant. Answer in one or two short sentences.";
const TURNS: { user: string; tool?: boolean }[] = [
  { user: "Name three primary colours." },
  { user: "What is the weather in Lisbon right now? Use the weather tool.", tool: true },
  { user: "Is that warm enough for a swim?" },
  { user: "Give me one fact about octopuses." },
  { user: "What is the weather in Oslo right now? Use the weather tool.", tool: true },
  { user: "Which of the two cities is warmer, in one sentence?" },
];
const TOOLS = [
  {
    type: "function",
    function: {
      name: "get_weather",
      description: "Get the current weather for a city.",
      parameters: { type: "object", properties: { city: { type: "string" } }, required: ["city"] },
    },
  },
];
const TOOL_RESULTS: Record<string, string> = {
  lisbon: '{"city":"Lisbon","temp_c":24,"sky":"sunny"}',
  oslo: '{"city":"Oslo","temp_c":9,"sky":"cloudy"}',
};

interface Row {
  turn: number | "warm-up";
  step: string;
  cache_n: number | null;
  prompt_n: number | null;
  predicted_n: number | null;
  prompt_per_second: number | null;
  predicted_per_second: number | null;
  first_token_ms: number | null;
  total_ms: number;
  finish_reason: string | null;
}

async function json(path: string) {
  const res = await fetch(route + path);
  if (!res.ok) throw new Error(`${path}: ${res.status}`);
  return res.json();
}

// Whether earlier thinking goes back in the requests, decided once from the
// model's capabilities, as the app does. Unknown stays false.
let sentThinking = false;

async function request(messages: ChatMessage[], round: number, withTools: boolean) {
  const fields = connection("llama").fields({ thinkingLevel: "default" }, { kind: "reply", round });
  const body = {
    model,
    stream: true,
    messages: buildWireMessages(messages, sentThinking),
    max_tokens: 2000,
    cache_prompt: true,
    ...fields,
    ...(withTools ? { tools: TOOLS } : {}),
  };
  const started = performance.now();
  const res = await fetch(`${route}/v1/chat/completions`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw new Error(`chat/completions: ${res.status} ${(await res.text()).slice(0, 300)}`);
  let first: number | null = null;
  let content = "";
  let reasoning = "";
  let finish: string | null = null;
  let timings: any = null;
  const calls: { id: string; name: string; arguments: string }[] = [];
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
      if ((d.content || d.reasoning_content || d.tool_calls) && first === null) first = performance.now() - started;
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
  const total = performance.now() - started;
  const t = timings ?? {};
  const num = (v: unknown) => (typeof v === "number" ? v : null);
  const row = {
    cache_n: num(t.cache_n),
    prompt_n: num(t.prompt_n),
    predicted_n: num(t.predicted_n),
    prompt_per_second: num(t.prompt_per_second),
    predicted_per_second: num(t.predicted_per_second),
    first_token_ms: first === null ? null : Math.round(first),
    total_ms: Math.round(total),
    finish_reason: finish,
  };
  const reply: ChatMessage = {
    role: "assistant",
    content,
    ...(reasoning ? { reasoning } : {}),
    ...(calls.length ? { toolCalls: calls.filter(Boolean).map((c, i) => ({ ...c, id: c.id || `call_${i}` })) } : {}),
  };
  return { row, reply };
}

function show(r: Row) {
  const f = (v: number | null, d = 0) => (v === null ? "-" : v.toFixed(d));
  const sent = r.cache_n === null && r.prompt_n === null ? null : (r.cache_n ?? 0) + (r.prompt_n ?? 0);
  console.log(
    `${String(r.turn).padStart(7)} ${r.step.padEnd(12)} sent ${f(sent).padStart(6)}  cache ${f(r.cache_n).padStart(6)}  fresh ${f(r.prompt_n).padStart(6)}  out ${f(r.predicted_n).padStart(5)}` +
      `  pp/s ${f(r.prompt_per_second, 1).padStart(7)}  tg/s ${f(r.predicted_per_second, 1).padStart(6)}  first ${f(r.first_token_ms).padStart(6)}ms  total ${f(r.total_ms).padStart(6)}ms  ${r.finish_reason}`,
  );
}

async function main() {
  // Refuse plainly if the model is not loaded (a router would load it).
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
  const nCtx = props?.default_generation_settings?.n_ctx ?? null;
  const ctxArg = entry.status?.args?.indexOf("--ctx-size");
  const ctxSize = nCtx || (ctxArg >= 0 ? Number(entry.status.args[ctxArg + 1]) : null);
  const caps = capabilitiesFromProps(props);
  sentThinking = benchSendsThinking(caps);
  console.log(
    sentThinking
      ? "Thinking is sent back: earlier assistant messages carry reasoning_content."
      : `Thinking is NOT sent back (${caps ? "the model's template does not say it keeps thinking" : "capabilities could not be read"}).`,
  );

  const rows: Row[] = [];
  const record = (turn: Row["turn"], step: string, row: Omit<Row, "turn" | "step">) => {
    const r = { turn, step, ...row };
    rows.push(r);
    show(r);
  };

  // Warm-up: an unrelated prompt, so the slot is awake and holds a different
  // prefix than the run. Not counted in the summary.
  const warm = await request([{ role: "system", content: SYSTEM }, { role: "user", content: "Say hello." }], 0, false);
  record("warm-up", "warm-up", warm.row);

  const history: ChatMessage[] = [{ role: "system", content: SYSTEM }];
  let toolId = 0;
  for (const [i, turn] of TURNS.entries()) {
    history.push({ role: "user", content: turn.user });
    let round = 0;
    for (;;) {
      const { row, reply } = await request(history, round, true);
      record(i + 1, round === 0 ? "reply" : `after tool`, row);
      history.push(reply);
      if (!reply.toolCalls?.length) break;
      for (const c of reply.toolCalls) {
        const city = /oslo/i.test(c.arguments) ? "oslo" : "lisbon";
        history.push({ role: "tool", content: TOOL_RESULTS[city], toolCallId: c.id || `bench_${toolId++}` });
      }
      round++;
      if (round > 3) break;
    }
  }

  const counted = rows.filter((r) => r.turn !== "warm-up");
  const sum = (k: "prompt_n" | "cache_n" | "predicted_n" | "total_ms") => counted.reduce((a, r) => a + (r[k] ?? 0), 0);
  const summary = {
    requests: counted.length,
    fresh_prompt_tokens: sum("prompt_n"),
    reused_tokens: sum("cache_n"),
    generated_tokens: sum("predicted_n"),
    wall_ms: sum("total_ms"),
    tool_calls_made: history.filter((m) => m.toolCalls?.length).length,
  };
  console.log("\nSummary (warm-up not counted)");
  console.log(`  requests ${summary.requests}, tool-call replies ${summary.tool_calls_made} (expected 2)`);
  console.log(`  fresh prompt tokens ${summary.fresh_prompt_tokens}`);
  console.log(`  reused tokens       ${summary.reused_tokens}`);
  console.log(`  generated tokens    ${summary.generated_tokens}`);
  console.log(`  wall time           ${(summary.wall_ms / 1000).toFixed(1)} s`);

  const date = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  mkdirSync("tmp/bench-results", { recursive: true });
  const file = `tmp/bench-results/${label.replace(/[^\w.-]+/g, "_")}-${date}.json`;
  writeFileSync(
    file,
    JSON.stringify({ label, date: new Date().toISOString(), code: codeVersion(), sentThinking, base, connectorId, model, build_info: props?.build_info ?? null, context_size: ctxSize, summary, requests: rows }, null, 2),
  );
  console.log(`Saved ${file}`);
}

main().catch((e) => {
  console.error(`Bench failed: ${e.message}`);
  process.exit(1);
});
