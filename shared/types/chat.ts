// Messages, tool calls, usage and the request/reply of one model call: what the
// chat loop and the app share. Types only: no code here.

import type Anthropic from "@anthropic-ai/sdk";
import type { ModelOptions, Purpose } from "./model.ts";

// How a run ended without finishing (see runEnd in the harness): the user stopped it,
// the server restarted, or another server took it over.
export type EndKind = "stopped" | "restart" | "taken-over";

export interface ToolCall {
  id: string;
  name: string;
  // JSON text, exactly as the model produced it.
  arguments: string;
  // Set to true, and saved, once the call was approved and is about to run.
  // After a crash it tells a call that began from one that never did. Never
  // sent to the model. Calls saved before this was recorded have none.
  started?: boolean;
}

// The facts of one reply's request that are worth keeping with the reply.
// Each is left out when the connection didn't say; more can be added here
// later (the context's makeup per request) without touching what reads it.
export interface ReplyLog {
  // The id the proxy gave the request: the `id` of its `upstream.end` line in
  // the server log (in the data folder's logs), to join the two.
  requestId?: string;
  // Why the reply ended, as the wire said it ("end_turn", "max_tokens",
  // "stop", "length"); the same word the server log's stopReason carries.
  stopReason?: string;
  // The tokens the reply wrote, thinking included (the provider's count).
  outputTokens?: number;
  // Whether the request asked the model to think. A reply cut at the limit
  // with no thinking text, but thinking on, is the case this tells apart.
  thinking?: boolean;
  // The reasoning effort the request carried. Left out when it carried none,
  // and on replies saved before this was recorded.
  effort?: string;
  // How many earlier assistant turns the request sent with their thinking.
  // Saved even when 0; a missing value means "not recorded", never zero.
  thinkingBack?: number;
  // How many of this reply's tool calls read back thinking the request left
  // out (read_thinking with one of the dropped ids). Saved even when 0; a
  // missing value means "not recorded", never zero.
  thinkingReads?: number;
  // Written only by earlier versions, and still read by `npm run why` for
  // chats saved then: a plan step's compaction got no summary in `tries`
  // tries and this request was cut instead. A compaction that fails now ends
  // the reply with the window-full failure (shared/harness/agent.ts), so
  // nothing writes it any more. `reason` is the last try's failure.
  compactionFallback?: { tries: number; reason: StepCompactionFailure };
}

// Why a compaction inside a reply got no summary: the server has no
// instruction text for it, reading it failed, the request failed, the reply
// stopped at its output limit (compactReplyLimit in shared/harness/compact.ts;
// a summary cut short is no summary), or the replies held no summary text
// (MAX_COMPACT_ROUNDS of them calling tools counts here).
export type StepCompactionFailure = "no instruction" | "instruction unreadable" | "request failed" | "cut at limit" | "no summary";

export interface ChatMessage {
  role: "system" | "user" | "assistant" | "tool";
  content: string;
  // On an assistant message: the id of the model that wrote it, for display.
  // Never sent to the model. Replies saved before this was recorded have none.
  model?: string;
  // Thinking tokens that Qwen-style models stream separately from the answer.
  reasoning?: string;
  // The reply had no text of its own: what the chat showed was a note the
  // model wrote for the user between tool calls. Saved by the wire at stream
  // time, and only when the connection says the shown text is a note, so a
  // later request can put what the user saw back in front of the model instead
  // of guessing from the text. Left out on every other reply.
  fromNote?: boolean;
  // On a reply with signed thinking (Claude's): its content exactly as the
  // Messages API returned it, which is sent back instead of rebuilding the
  // turn. Claude only takes back thinking unchanged, block by block.
  blocks?: Anthropic.ContentBlockParam[];
  // On the assistant message a round is streaming: pieces streamed so far and
  // the ms from the first piece to the latest one, for the live speed. Live
  // only: set while the round streams, removed when its stream ends, so it is
  // never saved or sent to the model.
  rate?: { pieces: number; ms: number };
  // Set on assistant messages that asked to run tools.
  toolCalls?: ToolCall[];
  // On an assistant message: what the model's note tools put under the reply
  // (an idea, something left for the user), shown in their own boxes. `kind` is
  // an id from NOTE_KINDS (replyNoteKinds.ts); `canDo` is set when the model
  // could do it itself with the user's approval (they get a button to say yes).
  // `done` is set when the user marked the action done; never sent to the model.
  // Never sent to the model as such; the call and its result are what the
  // history keeps.
  // `context` says where a note came up (a plan step: which step and the files
  // changed so far), so it can become a todo later.
  notes?: { kind: string; text: string; canDo?: boolean; done?: boolean; context?: string }[];
  // On the closing message of a plan run: it carries the notes the steps held
  // back. Its notes were already capped for the whole run, so the per-reply
  // caps don't apply to them.
  planNotes?: boolean;
  // Set on tool messages: which call this is the result of.
  toolCallId?: string;
  // Set on a tool message whose tool supplied one: a short outline of the
  // result (see ToolOutcome.outline). Only printed in the note that replaces
  // the result when it is left out of a request; never sent otherwise. Chats
  // saved before it existed have none, and keep the plain note.
  outline?: string;
  // Set on the result of a file change the user approved: the diff they saw,
  // with a few lines around each change. Never sent to the model.
  diff?: string;
  // Set on the messages of a plan step's turn: that step's id. They're sent to
  // the model like any other, but show under the step instead of in the chat.
  planStep?: string;
  // How long a step took and roughly how many tokens it used, for display.
  // On assistant messages it covers the thinking; on tool messages, the run:
  // from the turn loop taking up the call to its result being saved, but
  // restarted when the user answers a question the tool asked (an approval,
  // access, a path), so the wait for the answer and the first ask are left out.
  stats?: StepStats;
  // On a tool message a run saved: the call's whole time in ms, from the turn
  // loop taking it up to its result being saved, any wait for the user's
  // answer (an approval, access, a path) included. Unlike `stats.ms`, which
  // keeps its meaning above, it is never restarted. Never sent to the model.
  // Results saved before it was recorded have none, and so do results no
  // call produced: a compaction round's refusals and calls closed off after
  // a stop (closeOpenToolCalls).
  callMs?: number;
  // On the last message of a finished reply: how long the whole reply took,
  // from sending, and two speeds. `clientTps` is what reached the browser:
  // pieces streamed (about one token each) over the time they took to arrive,
  // across all rounds, leaving out waits for tools and first tokens.
  // `serverTps` is llama.cpp's own generation speed, for the last round. A big
  // gap means the server was slow to deliver, not the model to generate.
  took?: { ms: number; clientTps?: number; serverTps?: number };
  // On an assistant message a run saved (chat replies and plan steps, every
  // round, compaction rounds included): that one turn's own time in ms, from
  // sending its request to its stream ending (the last piece arrived). Not
  // the thinking (`stats.ms`) and not the whole reply (`took.ms`, on the last
  // message only), which keep their meanings. Never sent to the model.
  // Messages saved before it was recorded have none.
  turnMs?: number;
  // On an assistant message: what the model's server said about the one
  // request that wrote it, to trace a long or runaway reply from the saved
  // chat. Replies saved before this was recorded have none.
  replyLog?: ReplyLog;
  // Instructions sent to the model after this message's text, shown only on request:
  // the planning note on a message that gets a planning turn. It's saved with
  // the message, so every later request sends the same text and llama.cpp's
  // prompt cache keeps matching (see PLANNING_NOTE).
  note?: string;
  // On a user message: a chat update ("Chat update: …", see chatUpdate in
  // backend/tools/tools.ts), sent before `note` when it changed since the last one.
  // Saved for the same reason as `note`; shown only on request.
  update?: string;
  // On a user message sent while a plan ran: the step that saw it (counting
  // from 1), or notSeen if the plan ended before another step started. Shown
  // under the message; never sent to the model.
  seenByStep?: number;
  notSeen?: boolean;
  // On an assistant reply that was being written when the app stopped: kept on
  // screen as it stood, with a label, and never sent to the model.
  cutOff?: boolean;
  // On an assistant round that ended with no text and no tool call (its
  // reasoning alone): kept on screen as it streamed, and never sent to the
  // model. The first in a reply was asked again without it; a second ended
  // the reply (runTurn).
  endedEmpty?: boolean;
  // On the messages of a side question: one asked while a plan ran, answered
  // apart from it (backend/sessions/aside.ts). They are in the chat, but no plan step
  // sees them; a chat turn after the plan does.
  aside?: boolean;
  // On the message that asks the model for a compaction summary, and on its
  // reply (see shared/harness/compact.ts). The chat's history start points at the request.
  compaction?: boolean;
  // On the message that asks the model for a plan's handoff summary, and on
  // its reply and any refused calls (see shared/harness/handoff.ts): the app's
  // request, not something the user wrote. Not a compaction: the history start
  // never moves for it. Its text is sent like any message (conversation); this
  // field itself never is.
  handoff?: true;
  // Besides `handoff`, on the messages of the steps turn that follows the
  // summary inside a create_plan call (its request, the model's answer, its
  // results and reminders): they are treated as the handoff's in every way,
  // and this only tells the two turns apart (handoffPart, shared/harness/
  // handoff.ts), so the live line can say which one is being written. Never
  // sent.
  handoffSteps?: true;
  // On a user message: the response it replies to (its text). Shown in the
  // chat, so the history keeps what was answered; never sent to the model,
  // which only gets the message's own text.
  replyTo?: { text: string };
  // On a user message: references to images uploaded to this session. On a
  // tool message: images the tool returned (e.g. a saved screenshot), read
  // the same way as on a user message. The base64 data is read per request
  // and passed to the model; never saved into the session.
  images?: ImageRef[];
  // The verification result (shared/harness/verification.ts). On a main-chat
  // reply that ended: what verification said about it. On the user message the
  // loop adds when verification asked for a fix: the same result, marking the
  // message as the verification correction, not something the user wrote. The
  // correction's text is sent to the model like any user message
  // (conversation); this field itself never is.
  answerCheck?: VerificationResult;
  // On the user message the turn loop adds when a check-in is due
  // (shared/harness/checkIn.ts): marks it as the check-in, not something the
  // user wrote. Its text is sent like any user message (conversation); this
  // field itself never is.
  checkIn?: true;
  // On the user message the turn loop adds after a round that ended with no
  // text and no tool call (REASONING_RETRY_NOTE, runTurn): marks it as the
  // app's note, not something the user wrote, and not the start of a new
  // reply. Its text is sent like any user message (conversation); this field
  // itself never is.
  retryNote?: true;
  // On a plan step's "Do step N" message (runPlan): where a run of the step
  // starts, so a stopped step can be picked up from there (pickUpAt,
  // shared/harness/stepStop.ts). Chats saved before it have none. Never sent
  // to the model.
  opensStep?: true;
  // The "verifying" mark. On a main-chat reply: present only while
  // verification runs on it, so the page's live line can say so; taken off
  // when verification ends
  // (any verdict, a failure or a stop). Never sent to the model.
  answerChecking?: true;
}

// A verification result: what one verification found. `fix` is set when the
// verdict is "fix". "unclear" is an answer verification couldn't parse; it asks for nothing.
export interface VerificationResult {
  verdict: "ok" | "fix" | "unclear";
  fix?: string;
  rounds: number;
  ms: number;
  // What verification's own requests consumed, summed over its rounds (fresh
  // input, output, cache reads and writes). Left out when the provider gave
  // no counts, and on results saved before it was recorded.
  usage?: VerificationUsage;
  // Which verification kind ran (an id from the server's list,
  // backend/sessions/verificationKinds.ts, such as "singleCheck"). Left out on
  // results saved before it was recorded.
  kind?: string;
}

export interface VerificationUsage {
  input: number;
  output: number;
  cacheRead: number;
  cacheWrite: number;
}

export interface StepStats {
  ms: number;
  // Approximate: thinking counts streamed pieces (about one token each); a
  // tool result gets its share of the tokens the next turn had to read.
  tokens?: number;
}

// An image that was uploaded to a session: a reference to a file on disk.
// The base64 data is never saved into the session; it is read per request and
// passed to the model API, then discarded.
export interface ImageRef {
  id: string;
  mediaType: string;
}

export interface Usage {
  // Everything now in the model's context: prompt, tools, history and reply.
  contextTokens: number;
  // Generation speed, when the server reports it.
  tokensPerSecond?: number;
  // Tokens the server read fresh this turn (not from its cache): roughly what
  // was added since the previous turn, e.g. tool results.
  promptTokens?: number;
  // What this one reply consumed, for usage tracking. Input is the fresh
  // prompt tokens (cache hits are counted apart). Each is left out when the
  // provider didn't report it.
  inputTokens?: number;
  outputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  // Old tool results left out of this request (shared/harness/toolResults.ts): how many,
  // and the tokens that saved (Anthropic's own count on Claude, an estimate on
  // llama.cpp). Left out when nothing was.
  clearedResults?: number;
  clearedTokens?: number;
  // The reply's tool calls that asked again for a result that was left out.
  rereads?: number;
  // How many of the reply's tool calls read back thinking the request left
  // out (read_thinking with one of the dropped ids; toolResults.ts). Saved
  // even when 0; a missing value means "not recorded", never zero.
  thinkingReads?: number;
  // What this request was made of, in estimated tokens per bucket
  // (contextBuckets.ts). Set by streamChat; the reply loop stores it.
  buckets?: Buckets;
  // How much the estimates were scaled so the rows add up to the real prompt
  // (contextTokens minus outputTokens); left out when there was no basis.
  scale?: number;
  // Whether the request carried tool definitions. When it didn't, the tools
  // row is an earlier figure, kept as it was.
  toolsInRequest?: boolean;
  // The tool results this request sent whole (not left out), in estimated
  // tokens, before scaling. With `scale` it tells the next round how much of the
  // prompt was results, which can be left out, and how much can't.
  keptResultTokens?: number;
}

export interface StreamDelta {
  content?: string;
  reasoning?: string;
}

export interface ChatRequest {
  connectorId: string;
  model: string;
  messages: ChatMessage[];
  // The model's settings the message carries, and why this request is made:
  // the connection kind's module turns them into request fields (see
  // shared/connections). A background call has no settings.
  options?: ModelOptions;
  purpose: Purpose;
  tools?: unknown[];
  // The connector's kind and API. The kind is required: the connection's own
  // module builds the request and reads its answer; nothing guesses a vendor
  // from a shape.
  kind: Kind;
  api?: Api;
  // Image id → base64 data. Read per request from the server; never saved
  // into the session. Only meaningful on user messages.
  images?: Record<string, string>;
  // The model's context size in tokens, for a connection that leaves old tool
  // results out itself (llama.cpp): one reply's results are left out by a share
  // of it (replyWindow in shared/harness/toolResults.ts). Left out when the size
  // is unknown or the connection doesn't clear results here; the fixed marks
  // then apply.
  contextSize?: number;
  // The marks for this request's reply, in estimated tokens (the same unit the
  // cut counts in), when the reply has measured what its last request really
  // cost (nextResultsWindow in shared/harness/toolResults.ts). They replace the
  // ones contextSize gives, on every connection. Left out on a reply's first
  // request and wherever no real count was reported.
  resultsWindow?: { high: number; low: number };
  // Real tokens per estimated one, from the last real count the caller has
  // (Usage.scale): it calibrates the estimate of the fixed part when no
  // resultsWindow is given (replyWindow in shared/harness/toolResults.ts).
  // Left out, the estimate is taken as real.
  fixedScale?: number;
  // One report per step of a plan that just finished (stepReports in
  // shared/harness/planReports.ts): the request sends these in place of the
  // steps' messages; the saved chat keeps them. A list, so other plans' steps
  // can be added later. Left out or empty, the messages are sent as they are.
  stepReports?: { stepId: string; text: string }[];
  // Leave nothing out: no old tool result or thinking is cut, whatever the
  // request's size. Set for every chat reply and plan step request when the
  // `smartTrimming` preference is off (compaction does the work then), and
  // for a step's own compaction request. Left out, the request cuts as usual.
  keepAll?: boolean;
  // The tools figure (tokens) of the last request that carried tool
  // definitions, kept when this one carries none.
  toolsTokens?: number;
  // The most tokens the reply may write, thinking included. Set only on a
  // compaction request (compactReplyLimit in shared/harness/compact.ts), so its
  // reply fits in what is left of the window; the wire sends it in its own
  // field. Left out, the wire's usual cap (or none) applies.
  maxOutput?: number;
}

export interface ChatReply {
  // Whole, with arguments as the JSON text the model wrote.
  toolCalls: ToolCall[];
  usage?: Usage;
  // The reply's content as returned, when it has signed thinking, for the
  // message to keep (see ChatMessage). Only Claude signs its thinking.
  blocks?: Anthropic.ContentBlockParam[];
  // Set when the text the reply showed came from a note and not a text block,
  // for the message to keep (see ChatMessage.fromNote).
  fromNote?: boolean;
  // The id the proxy gave this request, the same one its `upstream.end` log
  // line carries (REQUEST_ID_HEADER in shared/connections/tap.ts). Left out
  // when the answer came by a way that sends none.
  requestId?: string;
  // Why the reply ended, as the wire said it (see ReplyLog.stopReason).
  stopReason?: string;
  // The reply stopped because it reached its output limit (or the window's
  // end), decided by the wire from its own stop word, so shared code never
  // reads a vendor's stop reason. Left out otherwise.
  cutAtLimit?: boolean;
  // Whether the request asked the model to think (Connection.thinkingAsked).
  thinking?: boolean;
  // The reasoning effort the request carried (Connection.effortSent). Left
  // out when it carried none.
  effort?: string;
  // How many earlier assistant turns the request sent with their thinking.
  // Set by every wire, 0 included; a reply without it was not recorded.
  thinkingBack?: number;
  // How many of this reply's tool calls read back thinking the request left
  // out (read_thinking with one of the dropped ids). Set by streamChat when
  // the reply made calls, 0 included; a reply without it was not recorded.
  thinkingReads?: number;
}

// What a connector is, and which API chat speaks to it (see Connector in
// backend/sessions/store.ts). "basalt" is a local inference engine that
// speaks llama.cpp's chat protocol, kept apart so llama.cpp-specific
// settings never show for it.
export type Kind = "llama" | "anthropic" | "basalt";

export type Api = "anthropic" | "openai";

export type Buckets = { system: number; tools: number; skills: number; conversation: number };

// One tool result of a request, in the order it is sent: its estimated size and
// whether it is an opened skill. A connection that clears old results on its
// own side takes them off the buckets by these (see accountClearing).
export type ToolResultSize = { tokens: number; skill: boolean };

// What leaving them out did to one request, for the usage log: how many
// results and roughly how many tokens were left out (estimated from their
// length; Anthropic reports its own count), and the calls they came from,
// so a later call that asks again can be counted as a re-read.
export type Cleared = { results: number; tokens: number; calls: { name: string; arguments: string }[] };
