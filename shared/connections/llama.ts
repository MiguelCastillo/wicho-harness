import { completionsWire, messagesWire } from "./wires.ts";
import { messagesCountPlan } from "./wires/messages.ts";
import { type Connection, InvalidOptions, type ThinkingBack, type VendorPreferences, plainChars, readErrorMessage } from "./types.ts";
import type { Capabilities, ChatMessage, ModelOptions, Purpose, TemplateProfile } from "../types/index.ts";

// llama.cpp. Think asks the chat template for a reasoning phase before the
// answer (llama.cpp ignores `thinking: {type: "disabled"}`; its template takes
// chat_template_kwargs instead). Small Qwen models can think for minutes on a
// trivial prompt, so it's a switch, and only the first request of a reply
// uses it: not the tool rounds after it, not a background call. A main-chat
// reply (with or without create_plan offered), a plan step and an aside all
// think on their first request. The step check thinks on its first round only.
//
// Keep thinking on (Settings → Llama, `thinkAllSteps`) turns that into every
// request of a reply, tool rounds included, so thinking does not switch
// inside a reply. That matters for the cache only when the effort line is
// written (effort unset, low or xhigh; see the note below): the start of the
// prompt then no longer changes between a reply's requests. Background calls
// still never think. At medium
// it makes no difference to the cache and only costs tokens. Left out or
// false, the rule above holds. Numbers: docs/guide.md, "Llama options".
//
// Why background calls never think: they are short, hidden work (a title, a
// summary) where a long reasoning phase only costs time.
// Why the first request thinks and later ones do not: the answer to the user's
// message is where thinking pays; tool rounds mostly pass results along.
//
// How this meets the effort line (see DEFAULT_EFFORT): the template writes
// "Reasoning effort is set to ..." at the top of the system message only when
// thinking is on, so the thinking-on and thinking-off requests of one chat
// start differently, and the server re-reads the system prompt and tools when
// thinking switches. At medium the template writes no such line, so the two
// prompts share their start and nothing is re-read. The effort is therefore
// sent only when this function says true, and never for background calls.
export function thinks(options: ModelOptions | undefined, purpose: Purpose, prefs?: VendorPreferences): boolean {
  if (options?.think !== true) return false;
  if (purpose.kind === "background") return false;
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
  if (typeof props?.media_marker === "string" && props.media_marker) out.mediaMarker = props.media_marker;
  return out;
}

// What the request holds in place of the image marker.
export const MEDIA_MARKER_REPLACEMENT = "[media marker removed]";

// llama.cpp reserves one image marker per server run, and refuses a whole
// request (HTTP 400 "Failed to tokenize prompt") that holds that text without
// an image to match, so a fetched page or pasted text that holds it would
// break every later request of the chat. The request is sent with the marker
// as plain text; the saved chat is never changed.
//
// What is replaced: the marker the server reported (/props media_marker, kept
// in the capabilities), and any text shaped like one (`<__media_` + letters
// and digits + `__>`, as seen on a b12973 server, and the default
// `<__media__>`), because the capabilities are kept across a server restart
// and a restart picks a new marker. Text with neither is returned as it is.
const MARKER_SHAPE = /<__media_[A-Za-z0-9]*__>/g;

export function withoutMediaMarker(text: string, caps: Capabilities | undefined): string {
  if (!text.includes("<__media_") && !(caps?.mediaMarker && text.includes(caps.mediaMarker))) return text;
  const reported = caps?.mediaMarker ? text.split(caps.mediaMarker).join(MEDIA_MARKER_REPLACEMENT) : text;
  return reported.replace(MARKER_SHAPE, MEDIA_MARKER_REPLACEMENT);
}

// The messages as this connection sends them: every piece of text a request
// carries (text, the update and note a user message is sent with, reasoning,
// a tool call's arguments) without the marker. A message with none is returned
// as the same object, and with none anywhere the same array, so a request
// without the marker is exactly what it was.
export function withoutMarkers(messages: ChatMessage[], caps: Capabilities | undefined): ChatMessage[] {
  let changed = false;
  const out = messages.map((m) => {
    const content = withoutMediaMarker(m.content, caps);
    const update = m.update === undefined ? undefined : withoutMediaMarker(m.update, caps);
    const note = m.note === undefined ? undefined : withoutMediaMarker(m.note, caps);
    const reasoning = m.reasoning === undefined ? undefined : withoutMediaMarker(m.reasoning, caps);
    const calls = m.toolCalls?.map((c) => {
      const args = c.arguments === undefined ? undefined : withoutMediaMarker(c.arguments, caps);
      return args === c.arguments ? c : { ...c, arguments: args as string };
    });
    const callsSame = !calls || calls.every((c, i) => c === m.toolCalls![i]);
    if (content === m.content && update === m.update && note === m.note && reasoning === m.reasoning && callsSame) return m;
    changed = true;
    return {
      ...m,
      content,
      ...(update !== undefined ? { update } : {}),
      ...(note !== undefined ? { note } : {}),
      ...(reasoning !== undefined ? { reasoning } : {}),
      ...(calls ? { toolCalls: calls } : {}),
    };
  });
  return changed ? out : messages;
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
// Whether the model gets no tools, because its template says it can't take
// them (takesTools false). Unknown and true both keep sending them. Not known:
// no real model reporting false has been seen (the test server's two models
// both say true), so what llama.cpp does with tools for such a template is
// untested; this is checked with made-up answers only.
export function withholdsTools(caps: Capabilities | undefined): boolean {
  return caps?.template?.takesTools === false;
}

export function sendsThinkingBack(caps: Capabilities | undefined): boolean {
  return caps?.template?.keepsThinking === true;
}

// The plain reasoning words go back, on either API style, only when the user
// turned the preference on and the template keeps thinking; else none. How
// much goes is not decided here: earlier thinking shares the old tool results'
// size budget (CutItems in shared/harness/toolResults.ts), which replaced a
// fixed count of the newest replies (chat 8f94483b thought more than its
// window in one step, so some limit is needed).
export function thinkingBack(caps: Capabilities | undefined, sendThinkingBack?: boolean): ThinkingBack {
  return sendThinkingBack === true && sendsThinkingBack(caps) ? { form: "plain" } : { form: "none" };
}

// The reasoning effort used when the user has chosen none: "medium", but only
// for a model whose template lists it. Both the Settings row (below) and
// fields() read this one constant, so the page and the request cannot drift.
//
// Where it applies: only the request, when it is built. Nothing is saved, so
// an old settings file stays "unset" and a reload or restart changes nothing
// stored. A level the user saved always wins over this (see fields()).
//
// Why medium (measured on one model, Qwen3.8-27B Q4_K_M on one llama.cpp
// server; the files are in docs/bench/):
// - effort-levels-check.md: the template puts a line "Reasoning effort is set
//   to <level>..." at the top of the system message, but only when thinking is
//   ON. With no level sent, the template behaves as xhigh. Low adds a short
//   line. Medium adds NO line. Thinking off adds none and ignores the level.
//   The server accepted low, medium and xhigh; "high" (not listed) gave a 500.
// - effort-cache-prompt-check.md: at medium the prompt with thinking on is an
//   exact prefix of the prompt with thinking off. At unset, low and xhigh the
//   two differ after 19 characters, so the server's saved start of the prompt
//   cannot be reused when thinking switches.
// - plan-cache-summary.md: in a chat with a plan (system prompt about 5,700
//   tokens), unset, low and xhigh pay ONE extra full read of the system prompt
//   and tools (about 5,800 tokens, about 4.5 s) at the first request that
//   switches thinking off; later switches read only the new content (173 vs 66
//   tokens). Medium costs the same as a chat that never thinks: 7,145 fresh
//   tokens per run against 13,300-13,900, and 9.3 s of prompt time against
//   14-14.5 s.
// - effort-summary.md: quality was the same within luck (36 trials per
//   setting; right 34, 35, 36, 35 for unset, low, medium, xhigh). Low and
//   medium used about a third fewer tokens on thinking-heavy tasks (low -38%,
//   medium -34%). Time differences under about 20% were noise.
//
// NOT known: other models or templates (a model without medium gets nothing
// sent, so it is unchanged), system prompts of other sizes, large pasted
// content (the extra read per switch grows with what is sent between tool
// results), long real chats, and quality on harder work than the puzzles
// used. To get the old behaviour (the model's own default, which is xhigh
// here), choose xhigh in Settings → Llama.
export const DEFAULT_EFFORT = "medium";

export const llama: Connection = {
  // llama.cpp serves both: the Completions wire for "openai", else Messages.
  wire: (api) => (api === "openai" ? completionsWire : messagesWire),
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
        "When the model's template keeps its thinking, send its thinking back on every API style, in the shape the connection uses. Earlier thinking counts toward the same size limit as old tool results: once a chat grows long, the oldest thinking is left out first, and the newest is always kept. Larger requests. In tests it sped up a model that thinks a lot about a hidden choice, changed nothing on tool tasks, and scored lower on two no-tool tasks. Off by default. Numbers are in the guide.",
    },
    {
      key: "reasoningEffort",
      label: "Reasoning effort",
      description:
        "How hard the model thinks. With nothing chosen, the app uses medium where the model offers it; otherwise it sends nothing and the model uses its own setting. Picking a level overrides that. Only applies when thinking is on. Medium keeps the start of the prompt the same with thinking on or off, so the server does not re-read the system prompt once per chat; in tests it answered about as well as the others and thinks less than xhigh. Changing the level in the middle of a chat re-reads the chat once.",
      levels: (caps) => caps?.template?.effortLevels ?? [],
      defaultLevel: DEFAULT_EFFORT,
    },
    {
      key: "thinkAllSteps",
      label: "Keep thinking on after tool results",
      description:
        "Normally the model thinks on the first request after your message and not after a tool result, which is faster. Unless the reasoning effort is medium, that switch changes the start of the prompt, so the server re-reads the system prompt once per chat. On keeps thinking on for every request, so that does not happen, but the model writes more after each tool result. Off by default. Only matters when the model's own thinking switch is on.",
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
  fields: (options, purpose, caps, _keep, prefs) => {
    const think = thinks(options, purpose, prefs);
    const listed = caps?.template?.effortLevels ?? [];
    // Which level is wanted:
    // 1. A level the user saved (a non-empty text) always wins. If the model
    //    does not list it, nothing is sent: it is NOT swapped for the default,
    //    because the user chose something else and a silent swap would hide it.
    // 2. Nothing saved (absent or empty): the default (see DEFAULT_EFFORT), but
    //    only when the model lists it. Unknown capabilities list nothing, so
    //    nothing is sent and the request is as it was before this preference.
    // Nothing here is written back to the saved settings.
    const saved = prefs?.reasoningEffort;
    const effort = typeof saved === "string" && saved !== "" ? saved : DEFAULT_EFFORT;
    // The effort goes only with thinking on (the template ignores it with
    // thinking off, and background calls never think), and only
    // when the template lists it (the server answers 500 to a level its
    // template does not know, e.g. "high" on the test model).
    const sendEffort = think && listed.includes(effort);
    return { chat_template_kwargs: { enable_thinking: think, ...(sendEffort ? { reasoning_effort: effort } : {}) } };
  },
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
  // Sent as text and tool calls; saved Claude blocks are never sent here. A
  // reply's reasoning is sent too when thinking goes back as plain text (both
  // wires send whatever reasoning the cut left on the message), so it weighs.
  sentChars: (m, back) => plainChars(m) + (back?.form === "plain" && m.role === "assistant" ? (m.reasoning?.length ?? 0) : 0),
  // The image marker is sent as plain text (see withoutMarkers).
  requestText: withoutMarkers,
  // llama.cpp has nothing worth retrying.
  maxRetries: 0,
  errorMessage: readErrorMessage,
  // llama.cpp writes no notes for the user between tool calls: its thinking is
  // always the model's own reasoning, whatever the block carries.
  classifyThinking: () => "reasoning",
  // The switch `fields` sent (see thinks above); a model with no switch is
  // sent none and thinks on its own, which is not something the app asked for.
  thinkingAsked: (sent) => (sent.chat_template_kwargs as { enable_thinking?: unknown } | undefined)?.enable_thinking === true,
  // The level `fields` sent in the template's arguments; none when it sent none.
  effortSent: (sent) => {
    const e = (sent.chat_template_kwargs as { reasoning_effort?: unknown } | undefined)?.reasoning_effort;
    return typeof e === "string" ? e : undefined;
  },
  // So its words can stream as they arrive, for the live Reasoning row.
  streamsThinking: true,
  sendsThinkingBack,
  thinkingBack,
  withholdsTools,
};
