import { completionsWire, messagesWire } from "./wires.ts";
import { messagesCountPlan } from "./wires/messages.ts";
import { type Capabilities, type Connection, InvalidOptions, type ModelOptions, type Purpose, type TemplateProfile, type VendorPreferences, plainChars, readErrorMessage } from "./types.ts";

// llama.cpp. Think asks the chat template for a reasoning phase before the
// answer (llama.cpp ignores `thinking: {type: "disabled"}`; its template takes
// chat_template_kwargs instead). Small Qwen models can think for minutes on a
// trivial prompt, so it's a switch, and only the first request of a reply
// uses it: not the tool rounds after it, not a planning reply, not a
// background call. The step check thinks on its first round only.
//
// Keep thinking on (Settings → Llama, `thinkAllSteps`) turns that into every
// request of a reply, tool rounds included, so the start of the prompt does
// not change between requests and the server's cache keeps working. Left out
// or false, the rule above holds.
export function thinks(options: ModelOptions | undefined, purpose: Purpose, prefs?: VendorPreferences): boolean {
  if (options?.think !== true) return false;
  if (purpose.kind === "background" || purpose.kind === "planning") return false;
  return prefs?.thinkAllSteps === true || purpose.round === 0;
}

// llama.cpp reports what a model takes in two places. The model list
// (GET /v1/models) has architecture.input_modalities for every model, loaded
// or not. GET /props?model=<id>, which only a loaded model answers (a router
// would load the model otherwise, so the page adds autoload=false), has
// modalities and the chat template. The server has no flag for "thinks", so it
// is read from the template: a template with enable_thinking has the switch
// Think turns (a template that thinks always has none to turn). reasoning_effort_levels is
// the template's own list (Qwen's is empty). A server that says nothing
// leaves the fact unknown.
export function readList(entry: any): Capabilities | undefined {
  const modalities = entry?.architecture?.input_modalities;
  if (!Array.isArray(modalities) || !modalities.length) return undefined;
  // Video is set only when the list says so; nothing is shown for "no".
  return {
    adaptiveThinking: false,
    efforts: [],
    images: modalities.includes("image"),
    ...(modalities.includes("video") ? { video: true } : {}),
  };
}

export function readProps(props: any, fromList?: Capabilities): Capabilities {
  const out: Capabilities = { adaptiveThinking: false, efforts: [], ...fromList };
  if (typeof props?.modalities?.vision === "boolean") out.images = props.modalities.vision;
  if (typeof props?.chat_template === "string" && props.chat_template) out.thinking = props.chat_template.includes("enable_thinking");
  const levels = props?.chat_template_caps?.reasoning_effort_levels;
  if (Array.isArray(levels)) out.reasoningEffortLevels = levels.filter((l: unknown) => typeof l === "string");
  const template = readTemplate(props);
  if (template) out.template = template;
  return out;
}

// The keys of chat_template_caps this reader knows; any other is listed in
// the profile's `raw`. Later layers add the keys they read here.
const KNOWN_CAPS = new Set([
  "supports_tools",
  "supports_tool_calls",
  "supports_parallel_tool_calls",
  "supports_system_role",
  "supports_preserve_reasoning",
  "supports_reasoning_effort",
  "reasoning_effort_levels",
  "supports_typed_content",
  "supports_string_content",
]);

// The template profile from a /props answer. A field is set only when the
// server said it; with nothing said at all there is no profile.
export function readTemplate(props: any): TemplateProfile | undefined {
  const out: TemplateProfile = {};
  const caps = props?.chat_template_caps;
  if (caps && typeof caps === "object" && !Array.isArray(caps)) {
    if (typeof caps.supports_preserve_reasoning === "boolean") out.keepsThinking = caps.supports_preserve_reasoning;
    if (Array.isArray(caps.reasoning_effort_levels)) out.effortLevels = caps.reasoning_effort_levels.filter((l: unknown) => typeof l === "string");
    if (typeof caps.supports_tools === "boolean") out.takesTools = caps.supports_tools;
    if (typeof caps.supports_parallel_tool_calls === "boolean") out.parallelToolCalls = caps.supports_parallel_tool_calls;
    if (typeof caps.supports_system_role === "boolean") out.systemRole = caps.supports_system_role;
    const unknown = Object.keys(caps).filter((k) => !KNOWN_CAPS.has(k));
    if (unknown.length) out.raw = unknown;
  }
  if (typeof props?.modalities?.video === "boolean") out.video = props.modalities.video;
  if (typeof props?.chat_template === "string" && props.chat_template) out.numberedImages = props.chat_template.includes("add_vision_id");
  return Object.keys(out).length ? out : undefined;
}

// Whether earlier assistant turns should go back with their reasoning. Only a
// template that said it keeps thinking (keepsThinking true) gets it; false and
// unknown both mean the request is sent as it always was.
export function sendsThinkingBack(caps: Capabilities | undefined): boolean {
  return caps?.template?.keepsThinking === true;
}

export const llama: Connection = {
  // llama.cpp serves both: the Completions wire for "openai", else Messages.
  wire: (api) => (api === "openai" ? completionsWire : messagesWire),
  reasoningIsSummary: false,
  needsCapabilities: true,
  capabilitiesPath: (model) => `/props?model=${encodeURIComponent(model)}&autoload=false`,
  // llama.cpp lists every model it can serve, loaded or not, by exact id.
  listsModel: (listed, id) => listed.some((m) => m.id === id),
  fromList: readList,
  fromAnswer: readProps,

  // The options on Settings → Llama. Add a row here for each new llama option.
  preferenceRows: [
    {
      key: "sendThinkingBack",
      label: "Send the model's thinking back",
      description:
        "When the model's template keeps its thinking, send it back with each turn. Larger requests. In tests it made a model that thinks a lot about a hidden choice about 5 times faster, changed nothing on tool tasks, and scored lower on two no-tool tasks (mostly empty replies). Off by default.",
    },
    {
      key: "thinkAllSteps",
      label: "Keep thinking on after tool results",
      description:
        "Normally the model thinks on the first request after your message and not after a tool result, which is faster but makes the server re-read most of the chat after each tool result. On keeps thinking on for every request: the server reuses its cache, but the model writes more after each tool result (about 2.5 s and 65-75% more tokens in a small test). Off by default. Only matters when the model's own thinking switch is on.",
    },
  ],

  // Think is offered unless the model's template is known to have no thinking switch.
  knobs: (caps) =>
    caps?.thinking === false
      ? []
      : [{ key: "think", label: "Think", help: "Think before answering. With it off, small models usually skip the tools." }],

  validate(raw) {
    const o: any = raw ?? {};
    if (o.think !== undefined && typeof o.think !== "boolean") throw new InvalidOptions("think must be true or false");
    // Claude's effort means nothing here; it is dropped, not refused.
    return o.think === undefined ? {} : { think: o.think };
  },

  // Not in the SDK's types, but both SDKs send the field.
  fields: (options, purpose, _caps, _keep, prefs) => ({ chat_template_kwargs: { enable_thinking: thinks(options, purpose, prefs) } }),
  headers: () => ({}),
  // llama.cpp has no experiment: the settings are left as they are.
  withExperiments: (options) => options,
  // llama.cpp has no server-side clearing, so the request is built without
  // the old tool results (toolResults.ts).
  clearsToolResultsHere: true,
  // Nothing is cleared on llama.cpp's side, so the buckets stand as counted.
  accountClearing: (buckets) => buckets,
  // The Messages-style API has a count_tokens call; the OpenAI-style one has none.
  countPlan: (api, model, system, tools) => (api === "openai" ? "unsupported" : messagesCountPlan(model, system, tools)),
  // Sent as text and tool calls; saved Claude blocks are never sent here.
  sentChars: plainChars,
  // llama.cpp has nothing worth retrying.
  maxRetries: 0,
  errorMessage: readErrorMessage,
  // llama.cpp writes no notes for the user between tool calls: its thinking is
  // always the model's own reasoning, whatever the block carries.
  classifyThinking: () => "reasoning",
  sendsThinkingBack,
};
