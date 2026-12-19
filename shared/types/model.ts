// A connection, a model, and what the model can do. Types only: no code here.

import type { Kind, Api } from "./chat.ts";

// How much effort Claude puts into a reply (the API's output_config.effort).
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export type ModelStatus = "loaded" | "loading" | "unloaded" | string;

export interface Model {
  id: string;
  // A name to show, when the server gives one (Anthropic's API does).
  name?: string;
  status: ModelStatus;
  inputs: string[];
  // Tokens the server gives this model's context, when it says.
  contextSize?: number;
  // Whether the server can delete it: true for downloaded models ("cache"),
  // false for ones defined in the server's preset file ("preset").
  canRemove?: boolean;
  // "cache" or "preset", as above.
  source?: string;
  // Extra files downloaded with it, e.g. ["mmproj"].
  sidecars?: string[];
  // File size in bytes
  size?: number;
  // What the list says about it, in the same shape a search result has.
  details?: ModelDetails;
  // What the model can do as far as the list says (Claude's list says all of
  // it; llama.cpp's only the images); see shared/connections. getCapabilities has
  // the rest, once asked.
  capabilities?: Capabilities;
}

export interface Connector {
  id: string;
  name: string;
  url: string;
  hasKey: boolean;
  kind: Kind;
  api: Api;
  // The model chat starts with on this server, when one was chosen.
  defaultModel?: string;
}

// The settings a message carries for its model (Settings → Models). One
// object, so a new setting is added here and in a connection module, nowhere
// else. thinkingLevel is llama.cpp's; effort is Claude's. Left out, the
// model's own default applies.
export interface ModelOptions {
  // No longer read by any connection (llama.cpp's old Think switch, replaced
  // by thinkingLevel). Kept in the type only while older code still names it;
  // a saved `think` in settings.json is left as it is, never rewritten.
  think?: boolean;
  // llama.cpp's thinking level for this model (Settings → Models): "default"
  // (thinking on, the app's default effort where the template lists it) or a
  // level from the model's template. Absent means None: no thinking. None is
  // not a level and is never saved as text.
  thinkingLevel?: string;
  effort?: Effort;
  // Claude's: the "progress notes" experiment is on for this message (see
  // Experiments below and withExperiments). Not a saved per-model setting: the
  // page adds it to each message from the experiments, so a queued message
  // keeps the value it was sent with.
  progressNotes?: boolean;
}

// Why a request is made. The same settings turn into different fields by it.
// `round` counts the requests of one reply (or one check), from 0.
export type Purpose =
  | { kind: "reply"; round: number } // a chat reply: round 0 is its first request, later ones follow tool calls
  | { kind: "planStep"; round: number } // a reply that does one plan step
  | { kind: "stepCheck"; round: number } // the check of a finished step
  | { kind: "verification"; round: number } // the check of a finished chat reply
  | { kind: "aside"; round: number } // a side question while a plan runs
  | { kind: "background" }; // session naming, a thread's report: one-shot, no settings

// What a model can do, as its connection says (a fact about the model, not a
// setting). Fetched once per model and kept (see getCapabilities in api.ts).
// Each connection fills what its server reports. An optional fact left out is
// unknown, which is not the same as false: unknown means the server said
// nothing, so the app offers the thing as if it were allowed (images, Think);
// only an explicit false takes it away.
export interface Capabilities {
  // Claude's: adaptive thinking is supported (Haiku 4.5 and Sonnet 4.5 can't).
  adaptiveThinking: boolean;
  // Claude's: the effort levels it takes; none when it takes no effort at all.
  efforts: Effort[];
  // Common facts, filled where the connection knows them.
  images?: boolean; // reads images
  video?: boolean; // reads video (llama.cpp's list says so; set only when true)
  pdf?: boolean; // reads PDFs
  thinking?: boolean; // thinks (Claude: any thinking; llama.cpp: its template has a thinking switch)
  contextSize?: number; // tokens of context it can take
  // Claude's: the most it writes in one reply, and the end of its life.
  maxOutput?: number;
  deprecated?: boolean; // Anthropic has marked it deprecated
  retiresAt?: string; // when it stops answering, as the API gives it
  // Claude's: Anthropic can clear old tool results on its side (context
  // editing's clear_tool_uses), so the request asks it to (see toolResults.ts).
  clearsToolResults?: boolean;
  // Claude's: the model writes progress notes between tool calls, so thinking
  // display "updates" (a beta) shows them apart from reasoning.
  progressUpdates?: boolean;
  // llama.cpp's: the reasoning_effort values its template renders distinctly,
  // lowest first. Not used for anything yet; empty for Qwen.
  reasoningEffortLevels?: string[];
  // The effort level the server says the model defaults to, when it reports
  // one (basalt's list entry: reasoning.default_effort). Left out when the
  // server said nothing; nothing is chosen from it yet.
  defaultEffort?: string;
  // What the model's chat template can do (see TemplateProfile). Left out
  // when the server did not answer; the llama connector fills it from
  // /props, and basalt's fills it from its list entry's reasoning report and
  // /props's chat_template_caps.
  template?: TemplateProfile;
  // llama.cpp's: the text this server run reserves for "an image goes here"
  // (/props media_marker). Left out when the server did not say.
  mediaMarker?: string;
}

// What a model's chat template does, as the server reports it. Every field is
// optional: a field left out is unknown, never false. Only an explicit answer
// from the server sets one. Later layers (sending thinking back, finish
// reason, effort control, image and video options) read their facts from here
// and add fields here; shared code asks the connector, it never reads the
// server's raw fields itself.
export interface TemplateProfile {
  // The template renders an assistant turn's reasoning_content, so sending the
  // thinking back lets the server reuse its cache
  // (chat_template_caps.supports_preserve_reasoning).
  keepsThinking?: boolean;
  // The reasoning_effort values the template renders distinctly (llama.cpp's)
  // or the model reports it supports (basalt's native reasoning list, in the
  // order the server advertises it), lowest first where the server lists them
  // that way. The Settings effort row's levels read this field.
  effortLevels?: string[];
  // The template takes tool definitions (supports_tools).
  takesTools?: boolean;
  // The template can render several tool calls in one assistant turn
  // (supports_parallel_tool_calls).
  parallelToolCalls?: boolean;
  // The template has a system role (supports_system_role).
  systemRole?: boolean;
  // The server says the model reads video (modalities.video).
  video?: boolean;
  // The template numbers images itself (its text mentions add_vision_id).
  numberedImages?: boolean;
  // Keys of chat_template_caps the reader did not know, so a new server
  // feature can be seen without a code change.
  raw?: string[];
}

export interface ModelDetails {
  sidecars?: string[]
  architecture?: string
  contextLength?: number
  parameters?: string
  quantizations?: string[]
  tools?: boolean
  thinking?: boolean
  /** Input kinds a downloaded model's server entry lists ("text", "image", "video"). */
  inputs?: string[]
  /** Size on disk in bytes, for a downloaded model. */
  sizeBytes?: number
}
