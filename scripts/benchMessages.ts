// How the template bench turns chat messages into request messages, kept apart
// from the bench script so a test can run it without a model. It does what the
// app does: the llama connector decides from the model's capabilities whether
// earlier thinking goes back, and that answer is the third argument of toWire.
// Unknown capabilities (undefined) mean no, exactly as in the app.
import { toWire } from "../shared/connections/wires/completions.ts";
import { connection } from "../shared/connections/index.ts";
import { readProps } from "../shared/connections/llama.ts";
import type { ChatMessage } from "../shared/api.ts";
import type { Capabilities } from "../shared/connections/types.ts";

// The capabilities the app would hold, from the model's /props answer; undefined
// when the answer could not be read.
export function capabilitiesFromProps(props: unknown): Capabilities | undefined {
  if (!props || typeof props !== "object" || Object.keys(props).length === 0) return undefined;
  return readProps(props);
}

export function benchSendsThinking(caps: Capabilities | undefined): boolean {
  return connection("llama").sendsThinkingBack(caps);
}

export function buildWireMessages(messages: ChatMessage[], sendThinking: boolean) {
  return messages.map((m) => toWire(m, undefined, sendThinking));
}
