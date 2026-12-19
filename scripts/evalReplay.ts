// Eval replay: one recorded request, several named variants, N runs each. A
// variant is a list of patches applied to the recorded request body before it
// is sent, so the same question can be asked again and again with small
// adjustments (an extra line in the system prompt, a set field) and the rate
// at which the reply goes wrong can be compared across variants.
//
//   npm run eval:replay -- <recording folder | request body file> --variants <file.json>
//                        [--runs N] [--connector name] [--path /v1/...] [--server http://127.0.0.1:5172] [--out folder]
//
// The source is read exactly like scripts/replay.ts reads it (a wire recording
// folder with meta.json and request.bin, or a saved request body file), and
// every run goes out through the same send machinery (replayOnce) and is
// summarized the same way (summarizeReply): keys never leave the server, the
// request goes to the server's proxy at /api/c/<connector id>/..., and the
// reply reading stays in the shared wire modules. replay.ts itself is not
// changed; this script only imports from it.
//
// The variants file is JSON, either an array of { name, patches } objects or
// an object map of name -> patches. A patch is one of:
//   { "op": "appendSystemText", "text": "..." }   appends text to the system
//     prompt (the top-level "system" of a Messages body, or the system-role
//     message of a Chat Completions body; created when the body has none)
//   { "op": "appendUserText", "text": "..." }     appends text to the last
//     user message (or adds one when there is none)
//   { "op": "setField", "field": "temperature", "value": 0.7 }
//     sets a top-level field of the body
// A variant with no patches is the baseline: the recorded bytes go out
// unchanged.
//
// Per run the out folder gets, under a folder named after the variant:
//   <run>.res.raw       the reply body as received
//   summary.jsonl       one line per run, the same fields replay.ts writes
// and the out folder also gets:
//   variants/<name>.req.body   the patched body each variant sent
//   summary.json               totals: per-variant outcome counts and rows
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { replyViewForPath } from "../shared/connections/replyView.ts";
import { tapForPath } from "../shared/connections/tap.ts";
import {
  listConnectors,
  pathForBody,
  pickConnector,
  readBodyFile,
  readRecording,
  replayOnce,
  summarizeReply,
  type ReplayOutcome,
  type ReplaySource,
} from "./replay.ts";

const CHECKOUT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

// --- Variants ----------------------------------------------------------------

export type EvalPatch =
  | { op: "appendSystemText"; text: string }
  | { op: "appendUserText"; text: string }
  | { op: "setField"; field: string; value: unknown };

export interface EvalVariant {
  name: string;
  patches: EvalPatch[];
}

const OPS = "appendSystemText, appendUserText, setField";

export function parsePatch(input: unknown): EvalPatch {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new Error(`a patch must be an object with an "op" (${OPS}); got ${JSON.stringify(input)}`);
  }
  const p = input as Record<string, unknown>;
  if (p.op === "appendSystemText" || p.op === "appendUserText") {
    if (typeof p.text !== "string") throw new Error(`patch ${JSON.stringify(p.op)} needs a "text" string`);
    return { op: p.op, text: p.text };
  }
  if (p.op === "setField") {
    if (typeof p.field !== "string" || p.field === "") throw new Error(`patch setField needs a non-empty "field" name`);
    if (!("value" in p)) throw new Error(`patch setField needs a "value"`);
    return { op: "setField", field: p.field, value: p.value };
  }
  throw new Error(`unknown patch op ${JSON.stringify(p.op)}; ops are ${OPS}`);
}

// The variants file: an array of { name, patches } objects, or an object map
// of name -> patches. Names must be unique; patches go through parsePatch.
export function parseVariants(json: unknown): EvalVariant[] {
  let entries: [string, unknown][];
  if (Array.isArray(json)) {
    entries = json.map((item, i) => {
      if (!item || typeof item !== "object" || Array.isArray(item)) {
        throw new Error(`variant ${i} is not an object with a "name" and a "patches" array`);
      }
      const v = item as Record<string, unknown>;
      if (typeof v.name !== "string" || v.name.trim() === "") throw new Error(`variant ${i} has no name`);
      if (!Array.isArray(v.patches)) throw new Error(`variant ${JSON.stringify(v.name)} needs a "patches" array`);
      return [v.name, v.patches] as [string, unknown];
    });
  } else if (json && typeof json === "object" && !Array.isArray(json)) {
    entries = Object.entries(json as Record<string, unknown>);
  } else {
    throw new Error("the variants file must be a JSON array of { name, patches } objects or an object map of name -> patches");
  }
  if (entries.length === 0) throw new Error("the variants file lists no variants");
  const seen = new Set<string>();
  return entries.map(([name, patches]) => {
    if (typeof name !== "string" || name.trim() === "") throw new Error("a variant has an empty name");
    if (seen.has(name)) throw new Error(`duplicate variant name ${JSON.stringify(name)}`);
    seen.add(name);
    if (!Array.isArray(patches)) throw new Error(`variant ${JSON.stringify(name)} needs a "patches" array`);
    return { name, patches: patches.map(parsePatch) };
  });
}

export function readVariants(file: string): EvalVariant[] {
  if (!existsSync(file)) throw new Error(`No such file: ${file}`);
  let json: unknown;
  try {
    json = JSON.parse(readFileSync(file, "utf8"));
  } catch {
    throw new Error(`${file} is not readable JSON`);
  }
  return parseVariants(json);
}

// --- Applying patches to the body ---------------------------------------------

// Appends text to a message content: strings get a blank line between, arrays
// of content blocks get a new text block. Anything else is refused, so a patch
// never silently does nothing.
function appendText(content: unknown, text: string, where: string): unknown {
  if (typeof content === "string") return content + "\n\n" + text;
  if (Array.isArray(content)) return [...content, { type: "text", text }];
  throw new Error(`can't append text to ${where}: its content is neither a string nor an array of blocks`);
}

const isMessage = (m: unknown): m is Record<string, unknown> => Boolean(m) && typeof m === "object" && !Array.isArray(m);

export function applyPatch(body: Record<string, unknown>, patch: EvalPatch): Record<string, unknown> {
  switch (patch.op) {
    case "appendSystemText": {
      if (body.system !== undefined) {
        return { ...body, system: appendText(body.system, patch.text, "the system prompt") };
      }
      if (Array.isArray(body.messages)) {
        const messages = [...body.messages];
        const at = messages.findIndex((m) => isMessage(m) && m.role === "system");
        if (at >= 0) messages[at] = { ...messages[at], content: appendText(messages[at].content, patch.text, "the system message") };
        else messages.unshift({ role: "system", content: patch.text });
        return { ...body, messages };
      }
      throw new Error('the body has no system prompt to append to (no top-level "system" and no messages)');
    }
    case "appendUserText": {
      if (!Array.isArray(body.messages)) throw new Error("the body has no messages to append a user turn to");
      const messages = [...body.messages];
      let at = -1;
      for (let i = messages.length - 1; i >= 0; i--) {
        if (isMessage(messages[i]) && messages[i].role === "user") {
          at = i;
          break;
        }
      }
      if (at < 0) return { ...body, messages: [...messages, { role: "user", content: patch.text }] };
      messages[at] = { ...messages[at], content: appendText(messages[at].content, patch.text, "the last user message") };
      return { ...body, messages };
    }
    case "setField":
      return { ...body, [patch.field]: patch.value };
  }
}

// The body with every patch applied, as bytes. A variant with no patches is
// the baseline: the recorded bytes go out exactly as they were recorded.
export function applyPatches(body: Uint8Array, patches: EvalPatch[]): Uint8Array {
  if (patches.length === 0) return body;
  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(body).toString("utf8"));
  } catch {
    throw new Error("the request body is not JSON, so variants can't patch it");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("the request body is not a JSON object");
  let out = parsed as Record<string, unknown>;
  for (const patch of patches) out = applyPatch(out, patch);
  return Buffer.from(JSON.stringify(out), "utf8");
}

// --- Running the variants ------------------------------------------------------

export interface VariantEvalOptions {
  server: string;
  // The proxy URL every run goes to: <server>/api/c/<connector id><path>.
  target: string;
  // The wire path the request goes out as, for the reply reading.
  path: string;
  source: Pick<ReplaySource, "body" | "method" | "requestHeaders">;
  variants: EvalVariant[];
  runs: number;
  outDir: string;
  log?: (line: string) => void;
}

export interface VariantEvalResult {
  name: string;
  dir: string;
  counts: Record<ReplayOutcome, number>;
  rows: Record<string, unknown>[];
}

// The folder name a variant's files live under: the name with everything but
// word characters, dots and dashes replaced, the same sanitizing replay.ts
// gives its own output folders.
export const variantDirName = (name: string) => name.replace(/[^\w.-]+/g, "_");

export async function runVariantEval(opts: VariantEvalOptions): Promise<VariantEvalResult[]> {
  const log = opts.log ?? (() => {});
  mkdirSync(path.join(opts.outDir, "variants"), { recursive: true });
  const results: VariantEvalResult[] = [];
  for (const variant of opts.variants) {
    const dirName = variantDirName(variant.name);
    const variantDir = path.join(opts.outDir, dirName);
    mkdirSync(variantDir, { recursive: true });
    const body = applyPatches(opts.source.body, variant.patches);
    writeFileSync(path.join(opts.outDir, "variants", `${dirName}.req.body`), body);

    const counts: Record<ReplayOutcome, number> = { acted: 0, empty: 0, length: 0, error: 0 };
    const rows: Record<string, unknown>[] = [];
    const summaryPath = path.join(variantDir, "summary.jsonl");
    log(`variant ${JSON.stringify(variant.name)}: ${opts.runs} run(s) into ${variantDir}`);
    for (let i = 1; i <= opts.runs; i++) {
      const row: Record<string, unknown> = { run: i, at: new Date().toISOString() };
      try {
        const result = await replayOnce(opts.target, { body, method: opts.source.method, requestHeaders: opts.source.requestHeaders });
        const summary = summarizeReply(result.status, opts.path, result.chunks);
        writeFileSync(path.join(variantDir, `${i}.res.raw`), result.raw);
        Object.assign(row, { requestId: result.requestId, seconds: result.seconds }, summary);
        counts[summary.outcome] += 1;
      } catch (e: any) {
        Object.assign(row, { status: null, outcome: "error", error: e?.message ?? String(e), seconds: null });
        counts.error += 1;
      }
      rows.push(row);
      writeFileSync(summaryPath, rows.map((r) => JSON.stringify(r)).join("\n") + "\n");
      log(JSON.stringify({ variant: variant.name, ...row }));
    }
    results.push({ name: variant.name, dir: variantDir, counts, rows });
  }

  writeFileSync(
    path.join(opts.outDir, "summary.json"),
    JSON.stringify(
      {
        server: opts.server,
        target: opts.target,
        path: opts.path,
        runs: opts.runs,
        variants: results.map(({ name, dir, counts, rows }) => ({ name, dir, counts, rows })),
      },
      null,
      2,
    ) + "\n",
  );
  return results;
}

// --- Command line ----------------------------------------------------------------

function arg(args: string[], name: string): string | undefined {
  const at = args.indexOf(name);
  return at >= 0 && at + 1 < args.length ? args[at + 1] : undefined;
}

const positional = (args: string[]) => args.filter((a, i) => !a.startsWith("--") && !(args[i - 1]?.startsWith("--") ?? false));

function defaultOutDir(name: string): string {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-");
  return path.join(CHECKOUT, "tmp", "wire", "eval", `${name.replace(/[^\w.-]+/g, "_")}-${stamp}`);
}

async function main() {
  const args = process.argv.slice(2);
  const positions = positional(args);
  const source = positions[0];
  const variantsFile = arg(args, "--variants");
  if (!source || !variantsFile) {
    console.error(
      "Usage: npm run eval:replay -- <recording folder | request body file> --variants <file.json>\n" +
        "           [--runs N] [--connector name] [--path /v1/...] [--server http://127.0.0.1:5172] [--out folder]",
    );
    process.exit(2);
  }
  const runs = Math.max(1, Number(positions[1] ?? arg(args, "--runs") ?? 5) || 5);
  const server = arg(args, "--server") ?? `http://127.0.0.1:${arg(args, "--port") ?? 5172}`;

  const variants = readVariants(variantsFile);

  // The source, read exactly like replay.ts reads it: a recording folder
  // brings its own connector and path; a body file needs them worked out.
  const connectors = await listConnectors(server);
  let resolved: ReplaySource;
  let name: string;
  if (existsSync(source) && !path.extname(source)) {
    resolved = readRecording(source);
    name = resolved.requestId ?? "recording";
  } else {
    const body = readBodyFile(source);
    const connector = pickConnector(connectors, arg(args, "--connector"));
    resolved = {
      body,
      connector: connector.name,
      method: "POST",
      path: pathForBody(body, connector, arg(args, "--path")),
      requestHeaders: { "content-type": "application/json" },
      from: "file",
    };
    name = path.basename(source, path.extname(source));
  }
  if (!tapForPath(resolved.path) && !replyViewForPath(resolved.path)) {
    console.error(`No wire reads ${resolved.path}; only /v1/messages and /v1/chat/completions can be replayed.`);
    process.exit(2);
  }
  const connector = pickConnector(connectors, resolved.connector);
  const target = `${server}/api/c/${connector.id}${resolved.path}`;

  const out = arg(args, "--out");
  const outDir = out ? path.resolve(out) : defaultOutDir(name);
  mkdirSync(outDir, { recursive: true });
  console.log(`Evaluating ${variants.length} variant(s), ${runs} run(s) each, via ${target}`);
  console.log(`Into ${outDir}`);

  const results = await runVariantEval({ server, target, path: resolved.path, source: resolved, variants, runs, outDir });
  for (const r of results) {
    console.log(`${r.name}: ${Object.entries(r.counts).map(([k, n]) => `${n} ${k}`).join(", ")}`);
  }
  console.log(`done: ${outDir}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}