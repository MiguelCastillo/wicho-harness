// basalt: a local inference engine that speaks llama.cpp's chat protocol
// (GET /health answers {"service": "basalt", ...}). It borrows the llama.cpp
// wires from the llama module and sends the same request-field shape
// (chat_template_kwargs), but its own knobs, settings check and field
// derivation: basalt's thinking is set by one effort dropdown per model (no
// Think switch, no Default entry), and the saved effort — the model's own
// native level string — is what turns thinking on. It reads its own
// capabilities: basalt reports what a model thinks in its
// list entry's native reasoning report, not in the template text (see
// readBasaltList below), so the borrowed llama readers, which decide
// "does it think" by looking for "enable_thinking" in the chat template, are
// not used here. Basalt specifics live in this module; shared code never
// checks a vendor's field.
//
// Model management (the `admin` paths below: listing, load, unload —
// endpoints confirmed in the server's /openapi.json) is basalt's own, not
// llama.cpp's; sleep/wake, VRAM, cache clear and metrics are a later layer
// and are not built here. Detection of a basalt server reads its GET
// /health answer: the pure check is `isBasaltHealth` below, the network read
// is the backend's probe (backend/models/connectors.ts), which asks this
// module and uses its answer, never checking the field itself.
//
// Why the borrowed members are getters: this module sits in an import cycle
// (index → basalt → llama → wires → completions → index), so the llama
// module's `llama` object is not evaluated yet when basalt.ts first runs.
// Reading a member here and now would capture undefined; the getters read
// it when it is asked, by which time every module has finished. The readList
// reference is fine as it is: function declarations are hoisted, initialized
// before any module evaluates.

import { llama, readList } from "./llama.ts";
import { InvalidOptions, type ChoiceEntry, type Connection, type Knob } from "./types.ts";
import type { Capabilities, Effort, ModelOptions, TemplateProfile } from "../types/index.ts";

// basalt identifies itself in the answer to GET /health:
// {"service": "basalt", ...}. A plain llama.cpp server's health answer has no
// such field. Pure, like the rest of the module: it reads an answer, does no
// I/O. The server's probe asks this and uses the answer (the repo's rule:
// vendor behaviour lives in the vendor's module).
export const isBasaltHealth = (body: unknown): boolean =>
  typeof body === "object" && body !== null && (body as { service?: unknown }).service === "basalt";

// What a model thinks, as basalt reports it: in the list entry's native
// reasoning report, reasoning: { supported_efforts: [...], default_effort:
// "..." } (recorded from a basalt 0.9 server: ["max", "high", "low", "none"],
// "high"). Its /props chat_template is a description of a Python file
// ("qwen4 encoder (serve/models/qwen4_encoding.py)"), never template text,
// so the borrowed llama readers — which decide "does it think" by looking
// for "enable_thinking" in the template text — answered false for every
// basalt model, and the Think switch and the effort row hid. These readers
// read basalt's own report instead. Pure, like the rest of the module.

// What the model list (GET /v1/models) says about a model. The modalities
// are read as llama.cpp's are (the entry's architecture is the same shape,
// via the borrowed readList); the reasoning is read from basalt's own field.
// A reported supported_efforts list — even an empty one — means the model
// reasons: thinking is true, and the effort levels are that same native
// list, in the template field (effortLevels) basalt's own dropdown knob
// reads and its settings check verifies a saved level against. An entry
// that says nothing reads as nothing (undefined); one with no reasoning
// field leaves thinking unknown, as the contract says (unknown offers the
// thing, only an explicit false takes it).
export function readBasaltList(entry: any): Capabilities | undefined {
  const reasoning = entry?.reasoning;
  const efforts = Array.isArray(reasoning?.supported_efforts)
    ? (reasoning.supported_efforts as unknown[]).filter((l: unknown): l is string => typeof l === "string")
    : undefined;
  const modalities = readList(entry);
  if (!modalities && !efforts) return undefined;
  const out: Capabilities = modalities ?? { adaptiveThinking: false, efforts: [] };
  if (efforts) {
    out.thinking = true;
    out.template = { ...out.template, effortLevels: efforts };
    const def = typeof reasoning.default_effort === "string" ? reasoning.default_effort : undefined;
    if (def) out.defaultEffort = def;
  }
  return out;
}

// What the answer at capabilitiesPath (GET /props) says, on top of what the
// list said. The reasoning facts the list entry reported are kept as they
// came: /props holds no reasoning report, and its chat_template is never
// read — it is a description of a Python file. What is read here: the
// modalities, and the structured chat_template_caps that say what the
// template takes (basalt answers them llama-shaped, but with
// supports_tool_calls where llama.cpp says supports_tools).
export function readBasaltProps(props: any, fromList?: Capabilities): Capabilities {
  const out: Capabilities = { adaptiveThinking: false, efforts: [], ...fromList };
  if (typeof props?.modalities?.vision === "boolean") out.images = props.modalities.vision;
  if (props?.modalities?.video === true) out.video = true; // set only when the answer says so, as in the list reading
  const template: TemplateProfile = { ...out.template };
  const caps = props?.chat_template_caps;
  if (caps && typeof caps === "object" && !Array.isArray(caps)) {
    if (typeof caps.supports_preserve_reasoning === "boolean") template.keepsThinking = caps.supports_preserve_reasoning;
    if (typeof caps.supports_tool_calls === "boolean") template.takesTools = caps.supports_tool_calls;
    if (typeof caps.supports_parallel_tool_calls === "boolean") template.parallelToolCalls = caps.supports_parallel_tool_calls;
    if (typeof caps.supports_system_role === "boolean") template.systemRole = caps.supports_system_role;
  }
  if (Object.keys(template).length) out.template = template;
  return out;
}

// Its own settings check: basalt's setting is the effort, saved as the
// model's native level string (which can be a level outside the app's Effort
// union). None is the setting left out — absent, null or empty is None, read
// the way llama.cpp's validateLlamaOptions reads an empty thinkingLevel — so
// the dropdown's None entry (the "" value) is never a refusal. Checked
// against the model's own reasoning report when it is known
// (caps.template.effortLevels, read by readBasaltList): a level the report
// does not list is refused, saying what it takes. Without capabilities (the
// ask failed) the value is kept as sent, and the request leaves it out
// (optionsFor offers no effort knob without caps). The old Think, llama.cpp's
// thinkingLevel and any other key are dropped, not refused.
function validateBasalt(raw: unknown, caps?: Capabilities): ModelOptions {
  const o: any = raw ?? {};
  if (o.effort === undefined || o.effort === null || o.effort === "") return {};
  if (typeof o.effort !== "string") throw new InvalidOptions("effort must be one of the model's levels");
  if (caps) {
    const levels = caps.template?.effortLevels ?? [];
    if (!levels.includes(o.effort)) {
      throw new InvalidOptions(
        levels.length
          ? `This model doesn't take effort ${o.effort}. It takes: ${levels.join(", ")}.`
          : "This model has no effort setting.",
      );
    }
  }
  return { effort: o.effort as Effort };
}

// The effort the saved settings ask for, or none: absent, empty, "none" (the
// None entry's own level — thinking off) or not text is no effort.
function savedEffort(options: ModelOptions | undefined): string | undefined {
  const e: string | undefined = options?.effort;
  return typeof e === "string" && e !== "" && e !== "none" ? e : undefined;
}

// The first letter capitalized, so the server's "max" reads as "Max".
const capitalize = (level: string) => level.charAt(0).toUpperCase() + level.slice(1);

export const basalt: Connection = {
  // The chat handling is llama.cpp's, borrowed member by member (imported,
  // never copied), so the two can't drift: when the Connection interface
  // grows, this literal fails to type-check and basalt decides what it does.
  get wire() {
    return llama.wire;
  },
  get needsCapabilities() {
    return llama.needsCapabilities;
  },
  get capabilitiesPath() {
    return llama.capabilitiesPath;
  },
  get listsModel() {
    return llama.listsModel;
  },
  // Its own management endpoints (confirmed in the server's /openapi.json),
  // not llama.cpp's: the list lives at /v1/models, and loading and unloading
  // at /v1/load and /v1/unload, each with a {model} body (ControlRequest).
  // It has no download, no delete and no event stream, so those are left
  // out: the model-admin routes refuse them (400) and the page offers no
  // downloading or deleting for a basalt connection.
  admin: {
    list: "/v1/models",
    load: "/v1/load",
    unload: "/v1/unload",
  },
  // Its own readers: the borrowed llama ones decide thinking from the
  // template text, which on basalt is a file description (see above).
  fromList: readBasaltList,
  fromAnswer: readBasaltProps,

  // Its own rows, empty for now: the attachment point for basalt-only
  // settings rows on the Settings page (the management paths are `admin`
  // above, not rows). With no rows here, a list of
  // connectors with basalt only shows no llama rows, and vice versa.
  preferenceRows: [],

  // Its own knob: one effort dropdown, drawn by the shared ChoiceDropdown
  // like every kind's. No Think switch — the "None" entry is how thinking is
  // turned off — and no "Default" entry, which is wrong for basalt. The
  // entries: None first (value "", the setting left out, tagged "off", so an
  // unsaved row shows None and picking None leaves the setting out — the
  // request side then sends thinking off, see basaltFields), then the
  // model's native levels from its reasoning report (readBasaltList keeps
  // them in template.effortLevels), in the order the server advertises them,
  // first letter capitalized and tagged "level"; the native "none" is not
  // listed again, None is it. A model known not to think, one whose entry
  // reported no reasoning, or unknown capabilities: no knob, no control.
  knobs(caps?: Capabilities): Knob[] {
    if (caps?.thinking === false) return [];
    const levels = (caps?.template?.effortLevels ?? []).filter((l) => l !== "none" && l !== "");
    if (!levels.length) return [];
    return [
      {
        key: "effort",
        label: "Effort",
        help: "How hard the model thinks before answering. None turns thinking off; a level thinks at that level.",
        entries: [
          { value: "", label: "None", meaning: "off" },
          ...levels.map((level): ChoiceEntry => ({ value: level, label: capitalize(level), meaning: "level" })),
        ],
      },
    ];
  },
  validate: validateBasalt,
  // The llama.cpp field shape (chat_template_kwargs, so the borrowed wires
  // and the borrowed thinkingAsked/effortSent readers below all keep
  // working), with thinking derived from the saved effort: a level turns
  // thinking on and sends the level — only where the model's own report
  // lists it, as llama.cpp's does, because a server answers an effort it
  // does not know with an error; a level it does not list still thinks, with
  // no level sent. None or nothing saved leaves thinking off (enable_thinking
  // false, no effort), which is the request side's default. Background calls
  // never think, llama.cpp's rule. llama.cpp's Qwen4 logit-bias hot fix is
  // not sent: its token ids are llama.cpp's, and basalt encodes with its own.
  fields: (options, purpose, caps) => {
    const level = savedEffort(options);
    const think = level !== undefined && purpose.kind !== "background";
    const listed = caps?.template?.effortLevels ?? [];
    const effort = think && level !== undefined && listed.includes(level) ? level : undefined;
    return {
      chat_template_kwargs: { enable_thinking: think, ...(effort ? { reasoning_effort: effort } : {}) },
    };
  },
  get headers() {
    return llama.headers;
  },
  get withExperiments() {
    return llama.withExperiments;
  },
  get clearsToolResultsHere() {
    return llama.clearsToolResultsHere;
  },
  get accountClearing() {
    return llama.accountClearing;
  },
  get countPlan() {
    return llama.countPlan;
  },
  get sentChars() {
    return llama.sentChars;
  },
  get requestText() {
    return llama.requestText;
  },
  get maxRetries() {
    return llama.maxRetries;
  },
  get errorMessage() {
    return llama.errorMessage;
  },
  get classifyThinking() {
    return llama.classifyThinking;
  },
  get thinkingAsked() {
    return llama.thinkingAsked;
  },
  get effortSent() {
    return llama.effortSent;
  },
  get streamsThinking() {
    return llama.streamsThinking;
  },
  get sendsThinkingBack() {
    return llama.sendsThinkingBack;
  },
  get thinkingBack() {
    return llama.thinkingBack;
  },
  get withholdsTools() {
    return llama.withholdsTools;
  },
};