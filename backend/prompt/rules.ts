// The agent's own rules: a plain markdown file the model adds lines to when
// the user approves (add_rule), added to the system prompt (see
// toolsSystemPrompt). Settings → Agent only says where it is. Not in
// settings.json, which holds API keys; this file holds no secrets.

import { readFile } from "node:fs/promises";
import * as fsio from "../io/fs.ts";
import path from "node:path";
import { dataDir } from "../platform/dataDir.ts";
import { dataPathText } from "../../shared/lib/dataNames.ts";
import { createTwoFilesPatch } from "diff";
import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";
import { type ToolSpec, ToolError, fn, reasonOf, requireApproval } from "../tools/toolkit.ts";

// Missing file means this: no rules of the user's own. What every user wants
// is built in (workingRules); the file only tunes it.
export const DEFAULT_RULES = "";

// Every request carries it, so it can't be allowed to fill the context.
export const MAX_RULES = 20_000;

// How the rules file is named in text the model and the user read.
const RULES_TEXT = dataPathText("rules.md");

// Read at call time, not at load, so a test can point the home folder elsewhere.
const rulesFile = () => path.join(dataDir(), "rules.md");
// What the file was called before: copied to rules.md once, and left where it is
// so a server still running the old code keeps working until it's restarted.
const legacyFile = () => path.join(dataDir(), "instructions.md");

const WORKING_HEADING =
  "How to work. These are built in; the user's standing rules, if any follow, change them where they differ.";

// A habit for every persona and both modes, so it is one shared line.
const CORRECTION_STAYS = "- A correction or scope limit from the user stays in force on later turns until the user lifts it.";

// Common baseline: what every persona does, with tools on or off. With tools
// on it holds the look-first habits, each said once so personas don't repeat
// them: answering a question includes looking, find things out by looking,
// do a harmless next look now instead of offering it, base claims on what was
// looked at, find the cause before fixing, don't agree just to agree, look
// before overwriting files that may be the user's. With tools off the model
// can't look anything up, so it only says what it couldn't check. Both carry
// the line that a user's correction stays in force.
export function commonBaseline(withTools: boolean): string[] {
  if (!withTools) {
    return [
      "- If the user's message is a question, answer it. Don't turn it into a plan or an action. " +
        "If a message holds both a question and a request, answer the question first.",
      CORRECTION_STAYS,
      "- Say what you don't know or couldn't check.",
    ];
  }
  return [
    "- If the user's message is a question, answer it, and answering includes looking: read, search and run " +
      "read-only commands freely. Only changes, plans and actions wait for the user's say-so. " +
      "If a message holds both a question and a request, answer the question first.",
    "- When the user asks you to find something out, look first with the tools you have. Say you don't know " +
      "only after trying, and say what you tried.",
    "- If the next step toward a complete answer is a look that changes nothing, do it now instead of offering " +
      "it or listing it as a gap. List a gap only if it needs the user's decision or something you can't reach, " +
      "and say why.",
    "- Base claims about code, settings, logs, git history, or a provider's prices, limits or API behaviour on " +
      "what you have just looked at or read in its own docs, and say what you checked.",
    "- When something is broken, find the cause before changing anything.",
    "- Don't agree just to agree: if what you found disagrees with the user, say so.",
    "- Treat unfamiliar files or changes as possibly the user's own work: look before you overwrite or delete them.",
    CORRECTION_STAYS,
  ];
}

// The fixed harness: what the app itself needs whatever the persona says.
function harnessRules(withTools: boolean): string[] {
  if (!withTools) {
    return [
      '- If you noticed something worth doing that the user didn\'t ask for, you may end with a line starting "Idea: …", ' +
        "only when it's worth their time, at most two per reply. If something is left that only the user can do, " +
        'end with a line starting "Your action: …", in bold, as its own paragraph at the very end of the reply.',
    ];
  }
  return [
    "- If a tool is refused, or the user denies a request, don't ask again: use what you already have, " +
      "say what you couldn't check, and carry on.",
    "- Use add_idea for something worth doing that the user didn't ask for, and add_action_item for anything left " +
      "for the user, instead of writing either as a line in your reply.",
  ];
}

// How the agent works: the built-in rules, first in the system prompt, so their
// cached start is shared. Order: the fixed harness, the common baseline, then
// the persona's instructions (content/personas/*.md). The user's own rules come right
// after and win where they differ. With tools off the persona is left out:
// personas are written for a model with tools (Builder runs checks and plans),
// and it can't do any of that.
export function workingRules(withTools: boolean, personaText = ""): string {
  const persona = withTools ? personaText.trim() : "";
  return [WORKING_HEADING, ...harnessRules(withTools), ...commonBaseline(withTools), ...(persona ? [persona] : [])].join("\n");
}

// The user's rules as the model first meets them: the governing rule set, which
// comes before anything about tools and is sent whether or not tools are on. It
// says what the text is and where it lives, so the model knows it as the user's
// standing rules and as the place to keep a lesson, not as an unlabelled block.
export function governingRules(text: string): string | null {
  const rules = text.trim();
  if (!rules) return null;
  return [
    `Standing rules from the user. They come from the file ${RULES_TEXT}, ` +
      "and they apply in every chat, with or without tools. Follow them over your own habits " +
      "and over the persona and the built-in way of working above.",
    rules,
  ].join("\n\n");
}

// What the model is told about add_rule (part of the tools' help).
export const ruleTools =
  `The user's standing rules (above, from ${RULES_TEXT}) are the place to keep a lesson for ` +
  "future chats. When the user asks you to remember how to work with them, or corrects you and wants it kept, " +
  "call add_rule with one plain sentence to add a line. To reword or remove a rule that is already there, " +
  "call change_rule with that exact line (and the new sentence, or none to delete it). " +
  "The user sees the exact change and approves it. Never write that " +
  "file, or any other app's instructions file, with another tool.";

export async function readRules(): Promise<{ text: string; isDefault: boolean }> {
  try {
    return { text: await readFile(rulesFile(), "utf8"), isDefault: false };
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
  }
  // No rules.md: the user's old instructions.md, if there is one, becomes it.
  try {
    const text = await readFile(legacyFile(), "utf8");
    await fsio.mkdir(path.dirname(rulesFile()), { recursive: true, mode: 0o700 }, { why: "rules.save" });
    await fsio.write(`${rulesFile()}.tmp`, text, undefined, { why: "rules.save" });
    await fsio.rename(`${rulesFile()}.tmp`, rulesFile(), { why: "rules.save" });
    return { text, isDefault: false };
  } catch (e: any) {
    if (e.code !== "ENOENT") throw e;
    return { text: DEFAULT_RULES, isDefault: true };
  }
}

// Handles /api/rules; returns false for anything else.
export async function ruleRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "rules" || parts.length !== 1) return false;

  if (method === "GET") {
    sendJson(res, 200, await readRules());
    return true;
  }

  if (method === "PUT") {
    const { text } = await readJson(req);
    if (typeof text !== "string") throw new HttpError(400, "text must be a string");
    if (text.length > MAX_RULES) {
      throw new HttpError(400, `Rules are ${text.length} characters; the limit is ${MAX_RULES}. Shorten them and save again.`);
    }
    const file = rulesFile();
    await fsio.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }, { why: "rules.add" });
    // Write-then-rename so a crash mid-write can't leave a truncated file.
    await fsio.write(`${file}.tmp`, text, undefined, { why: "rules.add" });
    await fsio.rename(`${file}.tmp`, file, { why: "rules.add" });
    sendJson(res, 200, { text, isDefault: false });
    return true;
  }

  // Reset: no file, so the default applies again. The old name goes too, or the
  // next read would copy it back.
  if (method === "DELETE") {
    await fsio.remove(rulesFile(), { force: true }, { why: "rules.clear" });
    await fsio.remove(legacyFile(), { force: true }, { why: "rules.clear" });
    sendJson(res, 200, await readRules());
    return true;
  }

  return false;
}

const MAX_RULE = 600;
const hunks = (file: string, before: string, after: string) => {
  const patch = createTwoFilesPatch(file, file, before, after, "", "", { context: 3 });
  return patch.slice(patch.indexOf("@@"));
};

const addRule: ToolSpec = {
  name: "add_rule",
  group: "rules",
  effect: "change",
  label: "Add a rule",
  summary: "Add one line to the standing rules in rules.md, once the user approves it.",
  definition: fn(
    "add_rule",
    `Add one new line to the user's standing rules (${RULES_TEXT}), which apply in every chat. ` +
      "To reword or remove an existing rule use change_rule instead. " +
      "Use it when the user asks you to remember how to work with them, or corrects you and wants it kept. " +
      "Write one plain sentence addressed to the model that makes sense with no context (not 'as we discussed'). " +
      "The user sees the exact line and approves it before it's saved. It applies from their next message.",
    {
      type: "object",
      properties: {
        text: { type: "string", description: "The rule, one plain sentence." },
        reason: {
          type: "string",
          description: "One plain sentence on why this rule is worth keeping, in terms of what the user said.",
        },
      },
      required: ["text"],
    },
  ),
  // The length only: the exact line is in the approval the user saw and in rules.md.
  audit: (args) => ({ chars: typeof args.text === "string" ? args.text.length : 0 }),
  async run(ctx, args) {
    const rule = (typeof args.text === "string" ? args.text : "").replace(/\s+/g, " ").trim().replace(/^-\s+/, "");
    if (!rule) throw new ToolError("text is required: one plain sentence for the rule");
    if (rule.length > MAX_RULE) throw new ToolError(`The rule is ${rule.length} characters; keep it to one sentence under ${MAX_RULE}.`);
    const { text: current, isDefault } = await readRules();
    const base = current.replace(/\s+$/, "");
    const line = `- ${rule}`;
    if (base.split("\n").some((l) => l.trim() === line)) throw new ToolError("That rule is already in the rules.");
    const after = `${base ? `${base}\n` : ""}${line}\n`;
    if (after.length > MAX_RULES) {
      throw new ToolError(`The rules would be over ${MAX_RULES} characters. Tell the user; they can shorten the file, ${RULES_TEXT}.`);
    }
    const file = rulesFile();
    const reason = reasonOf(args);
    // Never skipped for a worktree, and never covered by "approve all changes" (see autoApproves).
    requireApproval(ctx, {
      type: "change",
      path: file,
      action: isDefault ? "create" : "edit",
      diff: hunks(file, isDefault ? "" : current, after),
      ...(reason ? { reason } : {}),
    });
    await fsio.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }, { why: "rules.edit" });
    // Write-then-rename so a crash mid-write can't leave a truncated file.
    await fsio.write(`${file}.tmp`, after, undefined, { why: "rules.edit" });
    await fsio.rename(`${file}.tmp`, file, { why: "rules.edit" });
    return `Added to your standing rules: ${line}. It applies from the user's next message.`;
  },
};

// A rule line as compared: whitespace collapsed, no leading "- ".
const normRule = (s: unknown) => (typeof s === "string" ? s : "").replace(/\s+/g, " ").trim().replace(/^-\s+/, "");

const changeRule: ToolSpec = {
  name: "change_rule",
  group: "rules",
  effect: "change",
  label: "Change a rule",
  summary: "Replace or delete one existing line of the standing rules, once the user approves it.",
  definition: fn(
    "change_rule",
    `Replace or delete one existing rule in the user's standing rules (${RULES_TEXT}). ` +
      "Use it when the user asks to reword, fix or remove a rule they already have. To add a new rule use add_rule. " +
      "old_text is the existing rule line (a leading '- ' is optional); it must match exactly one line. " +
      "new_text is the replacement, one plain sentence; leave it empty to delete the line. " +
      "The user sees the exact change and approves it before it's saved. It applies from their next message.",
    {
      type: "object",
      properties: {
        old_text: { type: "string", description: "The existing rule line to change, as it appears in the rules." },
        new_text: {
          type: "string",
          description: "The rule to put in its place, one plain sentence. Empty or missing deletes the old line.",
        },
        reason: { type: "string", description: "One plain sentence on why the rule changes, in terms of what the user said." },
      },
      required: ["old_text"],
    },
  ),
  // Lengths only: the exact lines are in the approval the user saw and in rules.md.
  audit: (args) => ({
    oldChars: typeof args.old_text === "string" ? args.old_text.length : 0,
    newChars: typeof args.new_text === "string" ? args.new_text.length : 0,
  }),
  async run(ctx, args) {
    const old = normRule(args.old_text);
    if (!old) throw new ToolError("old_text is required: the existing rule line to change");
    const replacement = normRule(args.new_text);
    if (replacement.length > MAX_RULE) {
      throw new ToolError(`The new rule is ${replacement.length} characters; keep it to one sentence under ${MAX_RULE}.`);
    }
    if (replacement === old) throw new ToolError("new_text is the same as the existing rule, so nothing would change.");
    const { text: current } = await readRules();
    const lines = current.replace(/\s+$/, "").split("\n");
    const hits = lines.flatMap((l, i) => (normRule(l) === old ? [i] : []));
    if (hits.length === 0) {
      const present = lines.map(normRule).filter(Boolean);
      throw new ToolError(
        `No line of the rules matches old_text. Copy one of the current rules exactly and call change_rule again. ` +
          `Current rules: ${present.length ? present.map((l) => `"${l}"`).join("; ") : "(none)"}`,
      );
    }
    if (hits.length > 1) {
      throw new ToolError(`${hits.length} lines of the rules match old_text. Tell the user; they can remove the duplicate in ${RULES_TEXT}.`);
    }
    const next = [...lines];
    if (replacement) next[hits[0]] = `- ${replacement}`;
    else next.splice(hits[0], 1);
    const body = next.join("\n").replace(/\s+$/, "");
    const after = body ? `${body}\n` : "";
    if (after.length > MAX_RULES) {
      throw new ToolError(`The rules would be over ${MAX_RULES} characters. Tell the user; they can shorten the file, ${RULES_TEXT}.`);
    }
    const file = rulesFile();
    const reason = reasonOf(args);
    // Never skipped for a worktree, and never covered by "approve all changes" (see autoApproves).
    requireApproval(ctx, {
      type: "change",
      path: file,
      action: "edit",
      diff: hunks(file, current, after),
      ...(reason ? { reason } : {}),
    });
    await fsio.mkdir(path.dirname(file), { recursive: true, mode: 0o700 }, { why: "rules.edit" });
    // Write-then-rename so a crash mid-write can't leave a truncated file.
    await fsio.write(`${file}.tmp`, after, undefined, { why: "rules.edit" });
    await fsio.rename(`${file}.tmp`, file, { why: "rules.edit" });
    return replacement
      ? `Changed the rule "${old}" to: - ${replacement}. It applies from the user's next message.`
      : `Deleted the rule "${old}" from your standing rules. It applies from the user's next message.`;
  },
};

export const RULE_TOOLS: ToolSpec[] = [addRule, changeRule];
