// What a connection kind (llama.cpp, Anthropic) decides about a model: which
// settings it has, whether a settings object is valid, and which request
// fields the settings turn into. One module per kind (llama.ts, anthropic.ts)
// holds all of it; the rest of the app asks (see index.ts) and never checks
// the kind itself. No React, no I/O: pure, so the page and the server share it.

import type { Api, ChatMessage, ChatReply, ChatRequest, StreamDelta, Usage, Buckets, ToolResultSize, ModelOptions, Purpose, Capabilities, Effort } from "../types/index.ts";
import type { Tap } from "./tap.ts";

// How much effort Claude puts into a reply (the API's output_config.effort).
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const satisfies readonly Effort[];
export const isEffort = (v: unknown): v is Effort => typeof v === "string" && (EFFORTS as readonly string[]).includes(v);

// Switches for features still being tried (Settings → Models, "Experimental"),
// each off until the user turns it on. Saved on the server (backend/sessions/store.ts).
// A connection turns the ones it knows into settings on a message
// (withExperiments); the others ignore them.
export interface Experiments {
  // Claude: ask for the notes it writes before a tool call, apart from its
  // reasoning (thinking display "updates").
  progressNotes: boolean;
  // Server only: each plan thread works in its own git worktree, on its own
  // branch, instead of the project folder. No connection reads it.
  planWorktrees: boolean;
}

// One on/off preference a connector owns (Settings → its own page, e.g.
// Llama). The connector declares the rows as data; shared Settings code only
// draws the rows of the connector kinds the user has. `key` is a saved
// preference (backend/sessions/store.ts). A later option adds a row here and its key.
//
// A row with `levels` is a choice, not a switch: it offers "not set" and the
// levels the models' profiles list, and the page draws it only when at least
// one model lists a level. `levels` reads them from a model's capabilities, so
// the vendor's field names stay in its connector.
export interface PreferenceRow {
  key: "reasoningEffort";
  label: string;
  description: string;
  levels?: (caps: Capabilities | undefined) => string[];
  // For a choice row: the level the connector uses when the user has chosen
  // nothing, provided the model lists it. It is used when the request is built;
  // it is never saved. The page reads it only to name the first option
  // ("Default (medium)"), so shared code never needs the vendor's field names.
  defaultLevel?: string;
}

// Where this connection's server answers model management, as paths relative
// to the server's URL. The backend's model-admin routes (backend/models/
// modelAdmin.ts) ask this and never hardcode a vendor's paths; a path left
// out is a feature the server does not have, and the routes refuse it (400)
// instead of guessing: no `download` means no downloading, no `remove` means
// nothing to delete, no `progress` means no live model-event stream.
export interface AdminPaths {
  // Lists the server's models (GET).
  list: string;
  // Loads a model ahead of a request (POST, body {model}).
  load: string;
  // Unloads a model (POST, body {model}).
  unload: string;
  // Starts a download in the background (POST), when the server downloads.
  download?: string;
  // Removes a model from the server (DELETE), when it can.
  remove?: string;
  // The server-sent events stream of model events (GET), when it has one.
  progress?: string;
}

// What one dropdown entry means for thinking. The connection tags every entry
// it gives; the page never shows or relabels the tag, it only draws the label.
// Guard: shared/__tests__/choiceEntries.test.ts.
// - "off": thinking is turned off. The request this entry makes must not ask
//   the model to think (the connection's thinkingAsked answers false). Its
//   usual label is "None". Use it only for an entry that really disables
//   thinking; never call an off entry "Default".
// - "default": a real default reasoning level. Thinking stays on and the
//   level is left to the model or the app (no level, or only the connector's
//   own documented default, is sent). Its usual label is "Default". Never use
//   it for an entry that turns thinking off: that entry is "off".
// - "level": one named level the model takes (low, high, ...), sent as it is.
export type ChoiceMeaning = "off" | "default" | "level";

// One entry of a model-row dropdown, all given by the connection: the value
// saved (an empty string is the setting left out), the words shown for it, and
// what it means for thinking (ChoiceMeaning).
export interface ChoiceEntry {
  value: string;
  label: string;
  meaning: ChoiceMeaning;
}

// A dropdown on a model row (Settings → Models). The connection gives
// everything shown: the entries in order with their labels, the dropdown's
// label, its help (the tooltip), an optional helper line under it, and
// whether it is disabled. The shared dropdown (frontend/components/shared/
// ChoiceDropdown.tsx) owns only the look and bakes in no entry or label, so
// every connection's dropdown looks the same and lists its own entries. A
// saved value no entry holds shows as the entry whose value is "" (kept
// saved: only a pick changes it).
export interface ChoiceKnob {
  label: string;
  help: string;
  entries: ChoiceEntry[];
  helper?: string;
  disabled?: boolean;
}

// One setting a model row shows. `key` says which saved setting it changes:
// Claude's `effort`, or llama.cpp's per-model `thinkingLevel` (ModelOptions).
// For thinkingLevel a saved level is never dropped for not being listed
// (optionsFor keeps it): while the model isn't loaded its knob lists only
// None, with a helper line saying to load it.
export type Knob = { key: "think"; label: string; help: string } | ({ key: "effort" | "thinkingLevel" } & ChoiceKnob);

// The levels a choice knob lists (its "level" entries' values).
export const knobLevels = (knob: ChoiceKnob): string[] => knob.entries.filter((e) => e.meaning === "level").map((e) => e.value);

// Settings that don't suit the model (the message says what to change).
export class InvalidOptions extends Error {}

// What a wire reads out of a reply stream, whichever wire it is: the pieces
// the rest of the app understands. Later layers have wires produce these;
// for now they name the shared vocabulary.
export type StreamEvent =
  | { type: "text"; text: string } // words of the reply
  | { type: "thinking"; text: string } // reasoning words
  | { type: "call"; id: string; name: string; arguments: string } // a whole tool call, arguments as JSON text
  | { type: "usage"; usage: Usage }
  | { type: "error"; message: string } // the provider ended the stream with an error
  | { type: "stop"; reason?: string }; // the reply ended, with the provider's reason

// What a wire is handed besides the request.
export interface WireContext {
  // How many of the newest tool results go whole, for a server that clears the rest.
  keepToolResults?: number;
}

// One way of talking to a server: builds the request and reads the stream.
// Several connections can share a wire (llama.cpp serves both).
export interface Wire {
  name: Api;
  // The path a request to this wire goes to on the server.
  path: string;
  // A fresh reader of this wire's stream lines for the server's log (see tap.ts).
  tap(): Tap;
  // Streams one reply, calling onDelta for each piece of text or thinking.
  stream(req: ChatRequest, onDelta: (d: StreamDelta) => void, signal: AbortSignal, ctx?: WireContext): Promise<ChatReply>;
}

// One request to a provider's token-count endpoint, relative to the
// connector's proxy (/api/c/<id>).
export interface CountRequest {
  path: string;
  headers: Record<string, string>;
  body: Record<string, unknown>;
}

// The requests that measure the system prompt and the tool definitions
// exactly: system size = answer(withSystem) - answer(baseline), tools size =
// answer(withTools) - answer(baseline). `read` turns a parsed answer body into
// a token count, or undefined when it holds none (an error body).
export interface CountPlan {
  baseline: CountRequest;
  withSystem: CountRequest;
  withTools: CountRequest;
  read(answer: unknown): number | undefined;
}

export interface Connection {
  // The wire this connection uses for an API ("anthropic" when the API is
  // left out, as everywhere). A connection that doesn't serve the API gets
  // the Messages wire, as before.
  wire(api?: Api): Wire;
  // Whether knobs, validate and fields need the model's capabilities, so they
  // are asked for before a request (a failed ask leaves them unknown).
  needsCapabilities: boolean;
  // Where this connection asks for one model's capabilities, relative to the
  // connector's proxy (/api/c/<id>), or undefined when there is nowhere to ask.
  capabilitiesPath(model: string): string | undefined;
  // Whether the server's model list (read just now) holds this model id. A
  // chat's stored model that this says no to is shown in a notice and never
  // replaced. Every connection answers; shared code never compares ids itself.
  listsModel(listed: readonly { id: string }[], id: string): boolean;
  // Where the server answers model management (see AdminPaths): listing,
  // loading, unloading, and downloading, removing and the event stream when
  // the server has them. Left out: the connection has no model manager to
  // call (Anthropic's API). Shared and backend code ask this and never
  // hardcode a vendor's paths.
  admin?: AdminPaths;
  // What the model list says about a model, before anything is asked (a list
  // entry as the server sent it).
  fromList(entry: any): Capabilities | undefined;
  // What the answer at capabilitiesPath says, on top of what the list said.
  fromAnswer(answer: any, fromList?: Capabilities): Capabilities;
  // The settings this model has, with their allowed values.
  knobs(caps?: Capabilities): Knob[];
  // Checks a settings object (any shape) and returns it clean, with only the
  // settings this kind has. Throws InvalidOptions. Without capabilities the
  // values are checked for shape only.
  validate(raw: unknown, caps?: Capabilities): ModelOptions;
  // The request fields for these settings and this purpose. Settings may be
  // missing (a background call has none). `keepToolResults` is how many of the
  // newest tool results the request sends whole (all but requestCount in
  // toolResults.ts), for a server that clears the others itself; left out
  // while nothing is cleared.
  // `model` is the model id the request goes to, for a fix only one model
  // needs (llama.ts, qwen4Fields); left out, no such fix applies.
  fields(options: ModelOptions | undefined, purpose: Purpose, caps?: Capabilities, keepToolResults?: number, model?: string): Record<string, unknown>;
  // Headers the request needs for those fields (a beta a field belongs to).
  headers(caps?: Capabilities, options?: ModelOptions): Record<string, string>;
  // The message's settings with the experiments this connection knows added
  // to them, for this model. A connection with no experiment returns the
  // settings as they are. Shared code calls this and never reads an
  // experiment itself.
  withExperiments(options: ModelOptions, experiments: Partial<Experiments> | undefined, caps?: Capabilities): ModelOptions;
  // Whether the app leaves old tool results out of the request itself (see
  // clearOldToolResults in toolResults.ts). False where the server does it.
  clearsToolResultsHere: boolean;
  // How a server that clears old tool results on its own side is taken off the
  // context buckets. It gets the request's tool results in sent order (each with
  // its estimated size and whether it is a skill) and how many the server said
  // it cleared. Returns the buckets to show (never below zero). Every
  // connection answers; one that clears nothing returns the buckets as they
  // are. Shared code calls this and never works out the clearing itself.
  accountClearing(buckets: Buckets, results: ToolResultSize[], cleared: number): Buckets;
  // How to count the system prompt and the tool definitions exactly (the
  // provider's counting call, see CountPlan), or "unsupported" when this
  // connection (or its API) has no such call. Every connection answers. Pure:
  // the server makes the calls with the chat's stored connection and model.
  countPlan(api: Api | undefined, model: string, system: string, tools: readonly unknown[]): CountPlan | "unsupported";
  // How many characters this message is as this connection sends it (the
  // context buckets estimate from it). A connection that sends a message in a
  // shape of its own (Claude's saved blocks) answers for that shape; the
  // others answer plainChars. `back` is how earlier thinking goes back in this
  // request (the connection's own thinkingBack answer, asked before the cut);
  // a reply's reasoning still on the message after the cut weighs only when
  // that form sends it. Left out, no reasoning weighs (a doubt adds nothing).
  // Shared code asks and never reads a vendor field.
  sentChars(message: ChatMessage, back?: ThinkingBack): number;
  // The request's messages with the text this server can't take put right (a
  // reserved word it would refuse the whole request for). The saved chat is
  // never changed: it returns new messages, or the same array when nothing
  // needs changing. Every connection answers; one with no such text returns
  // the messages as they are. Shared code asks and never reads a vendor's text.
  requestText(messages: ChatMessage[], caps?: Capabilities): ChatMessage[];
  // How many times the SDK retries a failed request (never a stream under
  // way). Undefined leaves the SDK's own default.
  maxRetries: number | undefined;
  // The message inside a provider's error body (the body as the SDK parsed
  // it), or `fallback` when the body has none.
  errorMessage(body: unknown, fallback: string): string;
  // What one thinking block from this connection is: the model's reasoning, a
  // note it wrote for the user between tool calls, or "unknown" when this
  // connection can't tell (the caller logs that, and shows it as reasoning).
  // `sent` is the request fields this connection's own `fields` returned for
  // the request, so the connection can see what it asked for (Claude's
  // thinking display) without the caller knowing what that means. Every
  // connection answers; one with no notes always says "reasoning". Shared code
  // (wires, the log) asks this and never reads signatures or settings itself.
  classifyThinking(block: ThinkingBlock, sent: Record<string, unknown>): ThinkingKind;
  // Whether the request fields this connection's own `fields` returned ask the
  // model to think. Saved with the reply (ReplyLog.thinking), so a long reply
  // can be told from one that was never asked to think. Every connection
  // answers; shared code asks and never reads a vendor's field.
  thinkingAsked(sent: Record<string, unknown>): boolean;
  // The reasoning effort the request fields this connection's own `fields`
  // returned carry, or undefined when they carry none. Saved with the reply
  // (ReplyLog.effort), so what a request really asked for can be read back.
  // Every connection answers; shared code asks and never reads a vendor's field.
  effortSent(sent: Record<string, unknown>): string | undefined;
  // True when every thinking block from this connection is reasoning whatever
  // it carries, so a wire may hand its words over as they arrive instead of
  // holding the block until it closes (where classifyThinking is asked). Left
  // out: the wire holds each block, as Claude's notes need.
  streamsThinking?: true;
  // The text a connection puts in front of a reply's shown text when that text
  // came from a note and not from a text block, so the model knows what the
  // user saw. A note is the model's own words for the user, and sending them
  // back as if the model had said them would make it read them as its answer,
  // so the mark says what they are. Undefined when this connection has no such
  // text (nothing is added, and the request is sent as it always was). Shared
  // code asks this and never reads a vendor's field itself.
  shownTextMark?: string;
  // The preference rows this connection owns, for its Settings page. Left out:
  // none (Claude has none).
  preferenceRows?: PreferenceRow[];
  // The one level a "default" dropdown entry (ChoiceMeaning) may send, as this
  // connection documents it (llama.cpp's DEFAULT_EFFORT, sent only where the
  // template lists it). Left out: Default sends no level of its own (Claude).
  // The guard (shared/__tests__/choiceEntries.test.ts) holds Default to it;
  // the page never reads it.
  defaultLevel?: string;
  // Whether earlier assistant turns go back with their reasoning, for this
  // model. Unknown answers false (the request is sent as it always was). Every
  // connection answers; shared code asks and never reads a template field.
  sendsThinkingBack(caps: Capabilities | undefined): boolean;
  // How earlier assistant thinking goes back in a request, whichever wire
  // sends it: in what form, and on how many of the newest assistant replies
  // since the last user message (see ThinkingBack). Thinking always goes back
  // where the model can take it; there is no user preference for it. Every
  // connection answers; a wire only formats what this says, and shared code
  // never reads a signature or template field to decide it.
  thinkingBack(caps: Capabilities | undefined): ThinkingBack;
  // Whether this model gets no tool definitions at all, because its template
  // said it can't take them. Only a plain "no" from the template counts:
  // unknown answers false, so tools are sent as they always were. Every
  // connection answers; shared code asks and never reads a template field.
  withholdsTools(caps: Capabilities | undefined): boolean;
}

// A thinking block as a wire (or the server's log) collected it: whether it
// has any words, and the signature when the connection sends one (Claude does;
// llama.cpp doesn't). Not the words themselves: telling what a block is never
// needs them, and the log must not keep them.
export interface ThinkingBlock {
  hasText: boolean;
  signature?: string;
}
export type ThinkingKind = "reasoning" | "progress" | "unknown";

// How earlier thinking goes back, as a connection decides it:
// - "none": no earlier thinking is sent.
// - "signed": only the saved blocks the provider signed, as they came (Claude);
//   unsigned thinking is never sent.
// - "plain": the saved reasoning words, in the wire's own shape (thinking
//   blocks on the Messages wire, reasoning_content on Completions). Which
//   replies keep it is the size-based cut's choice (CutItems in
//   shared/harness/toolResults.ts), not the connection's.
export interface ThinkingBack {
  form: "none" | "signed" | "plain";
}

// A message as the plain chat shape sends it: its text plus each tool call's
// name and arguments.
export function plainChars(m: Pick<ChatMessage, "content" | "toolCalls">): number {
  return m.content.length + (m.toolCalls ?? []).reduce((n, c) => n + c.name.length + (c.arguments ?? "").length, 0);
}

// llama.cpp's errors are {error: {message}}, Anthropic's {type, error: {message}};
// the OpenAI SDK hands over the inner object, {message}. All three are read here.
export function readErrorMessage(body: unknown, fallback: string): string {
  const b = body as any;
  const found = b?.error?.message ?? b?.message;
  return typeof found === "string" && found ? found : fallback;
}

// Reads a settings object that may be older: before ModelOptions a message
// carried `thinkOn` and `effort` beside it. `modelOptions` wins when present.
// Never throws; anything unreadable is left out. Used for saved queues and
// for pages that haven't reloaded since.
export function readModelOptions(o: { modelOptions?: unknown; thinkOn?: unknown; effort?: unknown } | null | undefined): ModelOptions {
  const src: any = o?.modelOptions && typeof o.modelOptions === "object" ? o.modelOptions : { think: o?.thinkOn, effort: o?.effort };
  return {
    ...(typeof src.think === "boolean" ? { think: src.think } : {}),
    ...(typeof src.thinkingLevel === "string" && src.thinkingLevel ? { thinkingLevel: src.thinkingLevel } : {}),
    ...(isEffort(src.effort) ? { effort: src.effort } : {}),
    ...(typeof src.progressNotes === "boolean" ? { progressNotes: src.progressNotes } : {}),
  };
}
