import { completionsWire, messagesWire } from "./wires.ts";
import { messagesCountPlan } from "./wires/messages.ts";
import { type ChoiceEntry, type Connection, InvalidOptions, type Knob, type ThinkingBack, plainChars, readErrorMessage } from "./types.ts";
import type { Capabilities, ChatMessage, ModelOptions, Purpose, TemplateProfile } from "../types/index.ts";

// llama.cpp. The model's thinking level (saved per model as `thinkingLevel`)
// asks the chat template for a reasoning phase before the answer (llama.cpp
// ignores `thinking: {type: "disabled"}`; its template takes
// chat_template_kwargs instead). Small Qwen models can think for minutes on a
// trivial prompt, so None (no level saved) turns it off. With any other level,
// Default included, every request of a reply
// thinks: the first one and every tool round after it. A main-chat reply
// (with or without create_plan offered), a plan step, an aside and the step
// check all think on every round. Only background calls never think.
//
// Why background calls never think: they are short, hidden work (a title, a
// summary) where a long reasoning phase only costs time.
// Why tool rounds think too: thinking then never switches inside a reply.
// It costs more tokens after each tool result, but keeps the prompt start
// steady for the cache (below). Numbers: docs/guide.md, "Llama options".
//
// How this meets the effort line (see DEFAULT_EFFORT): the template writes
// "Reasoning effort is set to ..." at the top of the system message only when
// thinking is on. Since thinking no longer switches between a reply's
// requests, the effort line never changes the start of the prompt within a
// reply, whatever the level, and the server does not re-read the system
// prompt and tools for it. The effort is sent only when this function says
// true, and never for background calls.
//
// Only `thinkingLevel` is read: the old per-model Think switch (`think`) is
// left in settings files but means nothing here, and the old connector-wide
// reasoning effort preference is no longer read anywhere.
export function thinks(options: ModelOptions | undefined, purpose: Purpose): boolean {
  if (savedLevel(options) === undefined) return false;
  return purpose.kind !== "background";
}

// The level saved for the model, or none: absent, empty or not text is None.
function savedLevel(options: ModelOptions | undefined): string | undefined {
  const level = options?.thinkingLevel;
  return typeof level === "string" && level !== "" ? level : undefined;
}

// The reasoning effort sent with thinking on for a saved level, or none:
// - Default (THINKING_DEFAULT) asks for DEFAULT_EFFORT;
// - any other level asks for itself;
// and the asked level is sent only when the template lists it, because the
// server answers 500 to a level its template does not know (e.g. "high" on the
// test model). A level not listed is NOT swapped for the default: the user
// chose it, and it is sent again once the model lists it. Unknown capabilities
// (model not loaded) list nothing, so thinking goes on with no level.
export function effortFor(level: string, caps: Capabilities | undefined): string | undefined {
  const listed = caps?.template?.effortLevels ?? [];
  const asked = level === THINKING_DEFAULT ? DEFAULT_EFFORT : level;
  return listed.includes(asked) ? asked : undefined;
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

// The plain reasoning words go back, on either API style, whenever the
// template keeps thinking; else none (a template that drops thinking, or
// unknown capabilities). There is no user preference for it. How much goes is not decided here: earlier thinking shares the old tool results'
// size budget (CutItems in shared/harness/toolResults.ts), which replaced a
// fixed count of the newest replies (chat 8f94483b thought more than its
// window in one step, so some limit is needed).
export function thinkingBack(caps: Capabilities | undefined): ThinkingBack {
  return sendsThinkingBack(caps) ? { form: "plain" } : { form: "none" };
}

// The reasoning effort the Default thinking level asks for: "medium", but only
// for a model whose template lists it (see effortFor).
//
// Where it applies: only the request, when it is built. Nothing is saved: the
// saved level stays "default", so a reload or restart changes nothing stored.
// A named level the user saved always wins over this (see effortFor).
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
// here), choose xhigh as the model's thinking level in Settings → Models.
export const DEFAULT_EFFORT = "medium";

// HOT FIX, Qwen4 only: https://github.com/QwenLM/Qwen4/issues/26
// Qwen4 sometimes writes <|endoftext|> (token 248044) in the middle of a long
// thinking phase, most often while drafting a list or code. llama.cpp takes it
// as the end of the reply, so the reply ends with no text and no tool call.
// Every request to a Qwen4 model pushes that token far down. A chat turn ends
// with <|im_end|> (248046), which is left alone.
// - Why not a ban (`false`): llama.cpp refuses it when tools are sent ("EOG
//   tokens cannot be banned when a grammar is set").
// - Why the number, not the text: a text entry biases each piece the text
//   splits into, not the special token.
// - Measured: one real plan step request (chat 47bbc66d) replayed 6 times
//   ended empty 4 times as sent and 0 times with this bias.
// Remove once Qwen fixes the model or its template.
const QWEN4_ENDOFTEXT = 248044;
const QWEN4_ENDOFTEXT_BIAS = -30;
const QWEN4 = /qwen4(?!\d)/i;

export function qwen4Fields(model: string | undefined): Record<string, unknown> {
  return model && QWEN4.test(model) ? { logit_bias: [[QWEN4_ENDOFTEXT, QWEN4_ENDOFTEXT_BIAS]] } : {};
}

// The saved thinking level that means "thinking on, the app's default effort"
// (DEFAULT_EFFORT, sent only where the template lists it). None, no thinking,
// is the setting left out, never a saved text.
export const THINKING_DEFAULT = "default";

const THINKING_HELP = "How hard the model thinks before answering. None turns thinking off; with it off, small models usually skip the tools.";

// The words under the dropdown while the model's thinking options can't be known.
const THINKING_NEEDS_LOAD = "Load the model to see its thinking options.";

// The thinking-level dropdown a model row shows, by what is known of the
// model. The entries are all given here (the shared dropdown bakes in none),
// each tagged with what it means (ChoiceMeaning):
// - None: value "" (the setting left out), tagged "off": enable_thinking false;
// - Default: THINKING_DEFAULT, tagged "default": thinking on, sending only
//   DEFAULT_EFFORT and only where the template lists it;
// - each level the template lists, tagged "level", sent as it is.
// By what is known:
// - template known to have no thinking switch (caps.thinking false): none;
// - capabilities unknown (not loaded, or the server said nothing about the
//   template): only None, with a helper line saying to load the model;
// - template with the switch but no levels (Qwen's empty list): None, Default;
// - template that lists levels: None, Default, then its levels.
export function thinkingKnobs(caps: Capabilities | undefined): Knob[] {
  if (caps?.thinking === false) return [];
  const none: ChoiceEntry = { value: "", label: "None", meaning: "off" };
  const base = { key: "thinkingLevel" as const, label: "Thinking", help: THINKING_HELP };
  if (caps?.thinking !== true) return [{ ...base, entries: [none], helper: THINKING_NEEDS_LOAD }];
  const listed = caps.template?.effortLevels ?? [];
  const entries: ChoiceEntry[] = [
    none,
    { value: THINKING_DEFAULT, label: "Default", meaning: "default" },
    ...listed.filter((l) => l !== THINKING_DEFAULT && l !== "").map((l): ChoiceEntry => ({ value: l, label: l, meaning: "level" })),
  ];
  return [{ ...base, entries }];
}

// The settings check llama.cpp and basalt share: thinkingLevel is text, and
// absent (or null, or empty) is None. It is checked for shape only, with or
// without capabilities: a level the template doesn't list stays saved and is
// shown again once the model lists it (fields decides what is sent). The old
// Think switch and Claude's effort mean nothing here; they are dropped, not
// refused.
export function validateLlamaOptions(raw: unknown): ModelOptions {
  const o: any = raw ?? {};
  const level = o.thinkingLevel;
  if (level === undefined || level === null || level === "") return {};
  if (typeof level !== "string") throw new InvalidOptions("thinkingLevel must be text");
  return { thinkingLevel: level };
}

export const llama: Connection = {
  // llama.cpp serves both: the Completions wire for "openai", else Messages.
  wire: (api) => (api === "openai" ? completionsWire : messagesWire),
  needsCapabilities: true,
  capabilitiesPath: (model) => `/props?model=${encodeURIComponent(model)}&autoload=false`,
  // llama.cpp lists every model it can serve, loaded or not, by exact id.
  listsModel: (listed, id) => listed.some((m) => m.id === id),
  // The llama server's management API, the paths the backend's model-admin
  // routes proxy to (they ask this and never hardcode them).
  admin: {
    list: "/models",
    load: "/models/load",
    unload: "/models/unload",
    download: "/models",
    remove: "/models",
    progress: "/models/sse",
  },
  fromList: readList,
  fromAnswer: readProps,

  // No connector-wide options: the thinking level is set per model (knobs).
  preferenceRows: [],

  // What the Default thinking level may send (see effortFor).
  defaultLevel: DEFAULT_EFFORT,

  knobs: (caps) => thinkingKnobs(caps),

  validate: (raw) => validateLlamaOptions(raw),

  // Not in the SDK's types, but both SDKs send the field.
  // What goes, from the model's saved thinking level:
  // - None (no level): enable_thinking false, no effort;
  // - Default: thinking on, DEFAULT_EFFORT only if the template lists it;
  // - a named level: thinking on, that level only if the template lists it;
  // - unknown capabilities: thinking on for Default or a level, no effort.
  // Background calls never think (see thinks), so they send false and no
  // effort whatever is saved.
  // Nothing here is written back to the saved settings.
  fields: (options, purpose, caps, _keep, model) => {
    const think = thinks(options, purpose);
    const level = savedLevel(options);
    const effort = think && level !== undefined ? effortFor(level, caps) : undefined;
    return {
      chat_template_kwargs: { enable_thinking: think, ...(effort ? { reasoning_effort: effort } : {}) },
      ...qwen4Fields(model),
    };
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
