// The user's own rules: a plain markdown file the user edits in Settings →
// Agent, added to the system prompt (see toolsSystemPrompt). The model has no
// tool to change it. Not in settings.json, which holds API keys; this file
// holds no secrets.

import { readFile } from "node:fs/promises";
import * as fsio from "../io/fs.ts";
import path from "node:path";
import { dataDir } from "../platform/dataDir.ts";
import { dataPathText } from "../../shared/lib/dataNames.ts";
import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";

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

// Habits worded the same for a chat and a plan step, so each is said once.
const BASE_CLAIMS =
  "- Base claims about code, settings, logs, git history, or a provider's prices, limits or API behaviour on " +
  "what you have just looked at or read in its own docs, and say what you checked.";
const FIND_THE_CAUSE = "- When something is broken, find the cause before changing anything.";
const LOOK_BEFORE_OVERWRITING =
  "- Treat unfamiliar files or changes as possibly the user's own work: look before you overwrite or delete them.";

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
    BASE_CLAIMS,
    FIND_THE_CAUSE,
    "- Don't agree just to agree: if what you found disagrees with the user, say so.",
    LOOK_BEFORE_OVERWRITING,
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

// A plan step works on its own: no one is talking to it while it runs, and no
// user rules follow (the rules file is for chats only), so its heading says so.
const STEP_WORKING_HEADING = "How to work on this step. These are built in.";

// The step's version of the harness and the baseline, for a step's system
// prompt (steps always have tools). Same habits as a chat, reworded where the
// chat wording assumes a user talking: no question-or-request split, no waiting
// for the user's say-so (the step is the say-so for its own work), no asking
// again after a denial, disagreement goes into the reply. Then the step framing
// (content/prompts/plan/step-framing.md, read by stepFraming) when given; with
// none the step still runs with these lines. No persona and no user rules here.
export function stepWorkingRules(framingText?: string | null): string {
  const framing = framingText?.trim() ?? "";
  return [
    STEP_WORKING_HEADING,
    "- If a tool or a command is refused, don't try it again another way: use what you already have, " +
      "say in your closing reply what you couldn't check, and carry on.",
    "- Use add_idea for something worth doing that the step didn't ask for, and add_action_item for anything left " +
      "that only the user can do, instead of writing either as a line in your reply.",
    "- Looking is part of the work: read, search and run read-only commands freely. Make the changes the step " +
      "asks for, and no others.",
    "- When you need to find something out, look first with the tools you have. Say you don't know only after " +
      "trying, and say what you tried.",
    "- If the next move toward a complete result is a look that changes nothing, do it now instead of listing it " +
      "as a gap. List a gap only if it needs the user's decision or something you can't reach, and say why.",
    BASE_CLAIMS,
    FIND_THE_CAUSE,
    "- Don't agree just to agree: if what you found disagrees with the step or the plan, say so in your reply.",
    LOOK_BEFORE_OVERWRITING,
    "- A correction or scope limit given with the plan stays in force for the whole step.",
    ...(framing ? [framing] : []),
  ].join("\n");
}

// The user's rules as the model first meets them: the governing rule set, which
// comes before anything about tools and is sent whether or not tools are on. It
// says what the text is and where it lives, so the model knows it as the user's
// standing rules, not as an unlabelled block.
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
