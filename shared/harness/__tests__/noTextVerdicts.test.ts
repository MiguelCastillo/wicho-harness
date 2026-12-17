import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Every place where a model's answer decides what happens in a plan step reads
// an answer tool's fixed fields (report_step_check, report_step_verdict,
// ask_step_question), never words searched for in the model's text. Text
// matching misread before: a check wrote DONE, then quoted "isn't done"; a
// follow-up wrote "The check was right", fixed the step and ended with STEP
// DONE meaning "done now". This guard reads the harness and the server's
// session code as text and fails on any regex, string match or comparison
// built on the old verdict words: DONE, MISSING, STEP DONE, STEP NOT DONE,
// QUESTION.
//
// The one exception is display only: VERDICT_LINE in shared/harness/planThread.ts,
// which withoutVerdictLines uses to hide the verdict lines old chats still hold.
// It only changes what is drawn, so its helpers may not be used by the code
// that decides a step (anything here but planThread.ts and index.ts).

const ROOT = join(__dirname, "..", "..", "..");
const DIRS = ["shared/harness", "backend/sessions"];
const HINT =
  "a plan step's outcome must come from an answer tool's fields (readStepCheck, readStepVerdict, readStepQuestion in shared/harness/plan.ts), never from verdict words matched in model text";

// A regex body that names a verdict word, in any case.
const VERDICT_RE_BODY = /done|missing|question/i;
// A string that is a verdict word: the old upper-case words (STEP DONE and
// STEP NOT DONE included), or a verdict line in any case. A plain lower-case
// "done" is a status value and stays allowed.
const UPPER_VERDICT = /\b(DONE|MISSING|QUESTION)\b/;
const VERDICT_LINE_STRING = /step\s+(not\s+)?done|missing\s*:|question\s*:/i;

const ALLOWED_REGEX = [{ file: "shared/harness/planThread.ts", name: "VERDICT_LINE" }];
const DISPLAY_HELPERS = ["VERDICT_LINE", "withoutVerdictLines", "shownText", "onlyVerdict"];
const DISPLAY_FILES = ["shared/harness/planThread.ts", "shared/harness/index.ts"];

type Token = { kind: "string" | "regex"; text: string; at: number };

const REGEX_BEFORE = /(^|[(,=:[!&|?{};+\-*%<>~^]|\b(return|typeof|case|in|of|delete|void|throw|new|else|do|yield|await))\s*$/;

// Splits a source file into code with comments removed, strings shown as "S<n>"
// and regexes as /R<n>/, plus the tokens those stand for. Enough of a lexer
// for this repo's TypeScript; it isn't a parser.
function lex(src: string): { code: string; tokens: Token[] } {
  const tokens: Token[] = [];
  let code = "";
  let i = 0;
  const push = (kind: Token["kind"], text: string, at: number) => {
    tokens.push({ kind, text, at });
    code += kind === "string" ? `"S${tokens.length - 1}"` : `/R${tokens.length - 1}/`;
  };
  const readQuoted = (q: string): string => {
    let out = "";
    i++;
    while (i < src.length && src[i] !== q) {
      if (src[i] === "\\") {
        out += src[i + 1] ?? "";
        i += 2;
        continue;
      }
      if (q === "`" && src[i] === "$" && src[i + 1] === "{") {
        let depth = 1;
        i += 2;
        while (i < src.length && depth > 0) {
          const c = src[i];
          if (c === '"' || c === "'" || c === "`") readQuoted(c);
          else if (c === "{") depth++;
          else if (c === "}") depth--;
          i++;
        }
        out += "${}";
        continue;
      }
      out += src[i];
      i++;
    }
    return out;
  };
  while (i < src.length) {
    const c = src[i];
    const n = src[i + 1];
    if (c === "/" && n === "/") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    if (c === "/" && n === "*") {
      const end = src.indexOf("*/", i + 2);
      const stop = end < 0 ? src.length : end + 2;
      code += src.slice(i, stop).replace(/[^\n]/g, " ");
      i = stop;
      continue;
    }
    if (c === '"' || c === "'" || c === "`") {
      const at = i;
      const text = readQuoted(c);
      i++;
      push("string", text, at);
      continue;
    }
    if (c === "/" && REGEX_BEFORE.test(code.slice(-40))) {
      const at = i;
      let body = "";
      let inClass = false;
      i++;
      while (i < src.length && src[i] !== "\n" && (inClass || src[i] !== "/")) {
        if (src[i] === "\\") {
          body += src.slice(i, i + 2);
          i += 2;
          continue;
        }
        if (src[i] === "[") inClass = true;
        else if (src[i] === "]") inClass = false;
        body += src[i];
        i++;
      }
      i++;
      while (/[dgimsuyv]/.test(src[i] ?? "")) i++;
      push("regex", body, at);
      continue;
    }
    code += c;
    i++;
  }
  return { code, tokens };
}

// Each place in one file that decides by a verdict word, as "line: what".
function textVerdicts(src: string, file = ""): string[] {
  const { code, tokens } = lex(src);
  const lineOf = (at: number) => src.slice(0, at).split("\n").length;
  const bad: string[] = [];
  const flag = (t: Token, why: string) => bad.push(`${lineOf(t.at)}: ${why} ${JSON.stringify(t.text)}`);
  for (const m of code.matchAll(/(?:const|let|var)\s+(\w+)\s*=\s*\/R(\d+)\/|\/R(\d+)\//g)) {
    const t = tokens[Number(m[2] ?? m[3])];
    if (!VERDICT_RE_BODY.test(t.text)) continue;
    if (m[1] && ALLOWED_REGEX.some((a) => a.file === file && a.name === m[1])) continue;
    flag(t, "regex on a verdict word");
  }
  const stringUses: [RegExp, string][] = [
    [/\.(?:includes|startsWith|endsWith|indexOf|lastIndexOf|match|matchAll|search|split|replace|replaceAll)\(\s*"S(\d+)"/g, "text search for"],
    [/\bRegExp\(\s*"S(\d+)"/g, "RegExp built from"],
    [/[!=]==?\s*"S(\d+)"/g, "comparison with"],
    [/"S(\d+)"\s*[!=]==?/g, "comparison with"],
    [/\bcase\s+"S(\d+)"\s*:/g, "case on"],
  ];
  for (const [re, why] of stringUses) {
    for (const m of code.matchAll(re)) {
      const t = tokens[Number(m[1])];
      // A RegExp's source counts in any case; a plain string by the old words
      // or a verdict line, so status values like "done" stay allowed.
      const hit = why === "RegExp built from" ? VERDICT_RE_BODY.test(t.text) : UPPER_VERDICT.test(t.text) || VERDICT_LINE_STRING.test(t.text);
      if (hit) flag(t, why);
    }
  }
  return bad;
}

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.(ts|tsx)$/.test(name)) out.push(path);
  }
  return out;
}

const files = DIRS.flatMap((d) => sourceFiles(join(ROOT, d))).map((path) => ({
  rel: relative(ROOT, path),
  src: readFileSync(path, "utf8"),
}));

describe("no plan step is decided by verdict words in model text", () => {
  it("finds the harness and session files", () => {
    expect(files.some((f) => f.rel === "shared/harness/plan.ts")).toBe(true);
    expect(files.some((f) => f.rel === "backend/sessions/runners.ts")).toBe(true);
  });

  it("no harness or session code matches DONE, MISSING, STEP DONE, STEP NOT DONE or QUESTION", () => {
    const bad = files.flatMap((f) => textVerdicts(f.src, f.rel).map((b) => `${f.rel}:${b}`));
    expect(bad, `${bad.join("; ")}: ${HINT}`).toEqual([]);
  });

  it("the display-only exception stays display only", () => {
    const planThread = files.find((f) => f.rel === "shared/harness/planThread.ts")!.src;
    expect(planThread, "VERDICT_LINE moved; update ALLOWED_REGEX in this test").toMatch(/const VERDICT_LINE = \//);
    const users = files
      .filter((f) => !DISPLAY_FILES.includes(f.rel))
      .flatMap((f) => DISPLAY_HELPERS.filter((h) => new RegExp(`\\b${h}\\b`).test(lex(f.src).code)).map((h) => `${f.rel} uses ${h}`));
    expect(users, `${users.join("; ")}: the verdict-line helpers only change what is drawn; ${HINT}`).toEqual([]);
  });

  it("catches the old ways of reading a verdict", () => {
    const samples = [
      'if (/^\\s*DONE\\b/i.test(text)) return { done: true };',
      'const m = text.match(/^MISSING:\\s*(.*)$/m);',
      'if (last.trim().toUpperCase() === "STEP DONE") held = true;',
      'const notDone = reply.includes("STEP NOT DONE");',
      'const q = lines.find((l) => l.startsWith("QUESTION:"));',
      'const re = new RegExp("step\\\\s+done", "i");',
      'switch (word) { case "DONE": return true; }',
      'const verdict = /step\\s+(not\\s+)?done/i;',
    ];
    for (const s of samples) expect(textVerdicts(s), s).not.toEqual([]);
  });

  it("leaves status values, prompts and comments alone", () => {
    const samples = [
      'if (step.status === "done") count++;',
      'const prompt = "Call report_step_check; DONE in your text decides nothing.";',
      '// the old parser matched "STEP DONE" with text.includes("STEP DONE")',
      'const ratio = done / total / 2;',
      'const note = `Step ${n}: missing files`;',
    ];
    for (const s of samples) expect(textVerdicts(s), s).toEqual([]);
  });
});
