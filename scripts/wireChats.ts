// Wire chats: runs real chats through the app with the wire relay in between,
// so the capture shows what the app really sent to the model server and what
// came back. The app runs from --app with HOME set to a temporary folder, so
// the user's own data folder (settings, keys, chats) is never read or written.
//
//   npm run wire:chats -- [--app <checkout>] [--target <url>] [--model <id>] [--api anthropic|openai]
//       [--prompts <file>] [--label <name>] [--think-all-steps true] [--send-thinking-back false]
//       [--effort xhigh] [--verification singleCheck] [--planning true]
//       [--relay-port 9940] [--http-port 5156] [--https-port 5157] [--timeout-min 20] [--keep-home]
//
// Defaults mirror the usual setup: --app is this checkout, the target is the
// llama server at http://192.168.1.76:9931 on its anthropic API, Think on.
// A prompts file holds one prompt per non-empty line; without one, three
// prompts that each need several tool calls are sent. Each prompt gets its own
// chat, in a small project folder made inside the temporary HOME, tools on.
// The capture folder (tmp/wire/<label>-<date>) gets the relay's files (see
// wireRelay.ts), app.log (the app's output), session-<n>.json (each chat as the
// app saved it, to compare with the wire) and run.json (what was run).
// Read it with: npm run wire:show -- <capture folder>
import { spawn } from "node:child_process";
import { createWriteStream, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startRelay } from "./wireRelay.ts";

const CHECKOUT = resolve(dirname(fileURLToPath(import.meta.url)), "..");

const USAGE =
  "Usage: npm run wire:chats -- [--app <checkout>] [--target <url>] [--model <id>] [--api anthropic|openai] [--prompts <file>] [--label <name>]\n" +
  "  [--think-all-steps true] [--send-thinking-back false] [--effort xhigh] [--verification singleCheck] [--planning true]\n" +
  "  [--relay-port 9940] [--http-port 5156] [--https-port 5157] [--timeout-min 20] [--keep-home]";

// Prompts that need the model to look around the project before answering.
const DEFAULT_PROMPTS = [
  "Find where the order total is calculated in this project and tell me what it returns when the quantity is zero. Read the files you need before answering.",
  "List the files in this project, read the README and the config file, and tell me whether the port in the config matches the one the README gives.",
  "Search this project for TODO comments, open each file that has one, and summarize every TODO with the file it is in.",
];

// The small project each chat works in.
const PROJECT_FILES: Record<string, string> = {
  "README.md": "# shop\n\nA tiny order service. Start it with `node src/server.js`; it listens on port 8080.\n",
  "config.json": JSON.stringify({ port: 8081, currency: "EUR", taxRate: 0.21 }, null, 2) + "\n",
  "src/server.js":
    'import { createServer } from "node:http";\nimport config from "../config.json" with { type: "json" };\nimport { orderTotal } from "./orders.js";\n\n// TODO: read the port from the environment too.\ncreateServer((req, res) => {\n  res.end(String(orderTotal({ price: 10, quantity: 2 })));\n}).listen(config.port);\n',
  "src/orders.js":
    'import config from "../config.json" with { type: "json" };\nimport { discount } from "./discount.js";\n\nexport function orderTotal({ price, quantity }) {\n  if (quantity === 0) return null; // TODO: should this be 0?\n  const net = price * quantity * (1 - discount(quantity));\n  return Math.round(net * (1 + config.taxRate) * 100) / 100;\n}\n',
  "src/discount.js": "// Bulk discount: 10% from 10 items, 20% from 50.\nexport function discount(quantity) {\n  if (quantity >= 50) return 0.2;\n  if (quantity >= 10) return 0.1;\n  return 0;\n}\n",
};

// The app ports used by the user's own servers; never start on them.
const RESERVED_PORTS = [5170, 5171, 5172, 5173];

function parseArgs(args: string[]) {
  const value = (name: string, fallback: string) => {
    const at = args.indexOf(name);
    if (at < 0) return fallback;
    const v = args[at + 1];
    if (v === undefined || v.startsWith("--")) throw new Error(`${name} needs a value`);
    return v;
  };
  const bool = (name: string, fallback: boolean) => {
    const v = value(name, String(fallback));
    if (v !== "true" && v !== "false") throw new Error(`${name} must be true or false, got ${v}`);
    return v === "true";
  };
  const api = value("--api", "anthropic");
  if (api !== "anthropic" && api !== "openai") throw new Error(`--api must be anthropic or openai, got ${api}`);
  return {
    app: resolve(value("--app", CHECKOUT)),
    target: value("--target", "http://192.168.1.76:9931"),
    model: value("--model", "unsloth/Qwen4-35B-A3B-GGUF:Q4_K_XL"),
    api,
    prompts: args.includes("--prompts") ? resolve(value("--prompts", "")) : null,
    label: value("--label", "chats"),
    thinkAllSteps: bool("--think-all-steps", true),
    sendThinkingBack: bool("--send-thinking-back", false),
    reasoningEffort: value("--effort", "xhigh"),
    answerVerification: value("--verification", "singleCheck"),
    planning: bool("--planning", true),
    relayPort: Number(value("--relay-port", "9940")),
    httpPort: Number(value("--http-port", "5156")),
    httpsPort: Number(value("--https-port", "5157")),
    managerPort: 5150,
    timeoutMs: Number(value("--timeout-min", "20")) * 60_000,
    keepHome: args.includes("--keep-home"),
  };
}

type Options = ReturnType<typeof parseArgs>;

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// One call to the app's /api; a non-2xx answer throws with the app's message.
async function api(base: string, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}/api/${path}`, {
    method,
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  let data: any = text;
  try {
    data = JSON.parse(text);
  } catch {}
  if (!res.ok) throw new Error(`${method} /api/${path}: ${res.status} ${typeof data === "object" && data?.error ? data.error : text.slice(0, 300)}`);
  return data;
}

function makeProject(home: string) {
  const project = join(home, "project");
  for (const [name, text] of Object.entries(PROJECT_FILES)) {
    mkdirSync(dirname(join(project, name)), { recursive: true });
    writeFileSync(join(project, name), text);
  }
  return project;
}

function readPrompts(o: Options) {
  if (!o.prompts) return DEFAULT_PROMPTS;
  const list = readFileSync(o.prompts, "utf8").split("\n").map((l) => l.trim()).filter(Boolean);
  if (list.length === 0) throw new Error(`${o.prompts} has no prompts (one per non-empty line)`);
  return list;
}

// Starts the app's production server from the --app checkout with HOME set to
// the temporary folder, and waits until its /api answers.
async function startApp(o: Options, home: string, logPath: string) {
  const log = createWriteStream(logPath);
  const child = spawn(process.execPath, ["backend/api/main.ts"], {
    cwd: o.app,
    env: { ...process.env, HOME: home, HTTPS_PORT: String(o.httpsPort), HTTP_PORT: String(o.httpPort), MANAGER_PORT: String(o.managerPort) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  child.stdout.pipe(log);
  child.stderr.pipe(log);
  let exited: number | null = null;
  child.on("exit", (code) => (exited = code ?? -1));
  const base = `http://127.0.0.1:${o.httpPort}`;
  for (let waited = 0; waited < 60_000; waited += 500) {
    if (exited !== null) throw new Error(`the app exited (code ${exited}) before answering; see ${logPath}`);
    try {
      if ((await fetch(`${base}/api/preferences`)).ok) break;
    } catch {}
    await sleep(500);
  }
  if (exited === null && !(await fetch(`${base}/api/preferences`).then((r) => r.ok, () => false))) {
    child.kill("SIGTERM");
    throw new Error(`the app didn't answer on ${base} within 60 s; see ${logPath}`);
  }
  const stop = async () => {
    if (exited !== null) return;
    const gone = new Promise<void>((r) => child.once("exit", () => r()));
    child.kill("SIGTERM");
    // The app gives open requests 5 s to finish; after that, make sure it is gone.
    const timer = setTimeout(() => child.kill("SIGKILL"), 10_000);
    await gone;
    clearTimeout(timer);
    log.end();
  };
  return { base, stop };
}

// Waits until the chat has no run and its last message is the model's, or the
// timeout passes (then the reply is stopped). Answers how it ended.
async function waitForReply(base: string, id: string, timeoutMs: number) {
  const started = Date.now();
  let sawRun = false;
  while (Date.now() - started < timeoutMs) {
    const s = await api(base, "GET", `sessions/${id}`);
    if (s.run) sawRun = true;
    const last = s.messages?.[s.messages.length - 1];
    if (!s.run && (sawRun || last?.role === "assistant" || s.failed)) return { ended: s.failed ? "failed" : "done", seconds: Math.round((Date.now() - started) / 1000), failed: s.failed ?? null };
    await sleep(2000);
  }
  await api(base, "POST", `sessions/${id}/commands/stop`, { force: true }).catch(() => {});
  return { ended: "timeout", seconds: Math.round((Date.now() - started) / 1000), failed: null };
}

async function main() {
  let o: Options;
  try {
    o = parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`${(e as Error).message}\n${USAGE}`);
    process.exit(2);
  }
  for (const port of [o.httpPort, o.httpsPort, o.managerPort]) {
    if (RESERVED_PORTS.includes(port)) throw new Error(`port ${port} belongs to the user's own servers (5170-5173); pick another`);
  }
  if (!existsSync(join(o.app, "backend/api/main.ts"))) throw new Error(`${o.app} is not a wicho checkout (no backend/api/main.ts)`);
  if (!existsSync(join(o.app, "node_modules"))) throw new Error(`${o.app} has no node_modules; run npm install there first`);
  const prompts = readPrompts(o);

  const relay = await startRelay({ target: o.target, port: o.relayPort, label: o.label });
  console.log(`Relay http://127.0.0.1:${relay.port} -> ${o.target}, saving to ${relay.out}`);
  const home = mkdtempSync(join(tmpdir(), "wicho-wire-home-"));
  const project = makeProject(home);
  const chats: { id: string; prompt: string; ended: string; seconds: number; failed: string | null }[] = [];
  let app: Awaited<ReturnType<typeof startApp>> | null = null;
  try {
    app = await startApp(o, home, join(relay.out, "app.log"));
    console.log(`App from ${o.app} on ${app.base} (HOME=${home})`);
    const base = app.base;
    const connector = await api(base, "POST", "connectors", { name: "wire relay", url: `http://127.0.0.1:${relay.port}`, kind: "llama", api: o.api });
    await api(base, "PUT", `connectors/${connector.id}`, { url: `http://127.0.0.1:${relay.port}`, name: "wire relay", defaultModel: o.model });
    await api(base, "PATCH", "preferences", {
      thinkAllSteps: o.thinkAllSteps,
      sendThinkingBack: o.sendThinkingBack,
      reasoningEffort: o.reasoningEffort,
      answerVerification: o.answerVerification,
    });
    await api(base, "PATCH", "model-settings", { model: o.model, connectorId: connector.id, think: true });

    for (const [i, prompt] of prompts.entries()) {
      const id = `wire-${Date.now().toString(36)}-${i + 1}`;
      await api(base, "POST", "sessions", { id, connectorId: connector.id, model: o.model, workingDir: project });
      console.log(`Chat ${i + 1}/${prompts.length} (${id}): ${prompt.slice(0, 80)}${prompt.length > 80 ? "…" : ""}`);
      await api(base, "POST", `sessions/${id}/commands/message`, { text: prompt, toolsOn: true, modelOptions: { think: true }, planning: o.planning });
      const end = await waitForReply(base, id, o.timeoutMs);
      console.log(`  ${end.ended} after ${end.seconds}s${end.failed ? `: ${end.failed}` : ""}`);
      writeFileSync(join(relay.out, `session-${i + 1}.json`), JSON.stringify(await api(base, "GET", `sessions/${id}`), null, 2));
      chats.push({ id, prompt, ...end });
    }
  } finally {
    await app?.stop();
    await relay.close();
    const { app: appPath, target, model, api: wire, label, thinkAllSteps, sendThinkingBack, reasoningEffort, answerVerification, planning } = o;
    writeFileSync(
      join(relay.out, "run.json"),
      JSON.stringify({ time: new Date().toISOString(), app: appPath, target, model, api: wire, label, preferences: { thinkAllSteps, sendThinkingBack, reasoningEffort, answerVerification }, planning, exchanges: relay.exchanges(), chats }, null, 2),
    );
    if (o.keepHome) console.log(`Kept the temporary HOME at ${home}`);
    else rmSync(home, { recursive: true, force: true });
  }
  console.log(`\nCaptured ${relay.exchanges()} exchange(s) in ${relay.out}`);
  console.log(`Sessions: ${chats.map((c) => `${c.id} (${c.ended})`).join(", ")}`);
  console.log(`Read it with: npm run wire:show -- ${relay.out}`);
}

main().catch((e) => {
  console.error(`wire:chats: ${(e as Error).message}`);
  process.exit(1);
});
