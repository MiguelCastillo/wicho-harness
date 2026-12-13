// The banner for a load that failed (the chat list at startup, the connections,
// the preferences, the model settings). Whether it is transient is decided here,
// where the error is made: a request that got no answer at all will pass when
// the server is back, so it is transient and names its own check; any other
// failure (the server answered with a refusal) keeps the server's wording and
// is dismissible.

import { ServerUnreachableError } from "../../shared/api";
import type { ChatError } from "./chatErrors";

// What each load is called in plain words, and the id of its check. The id is
// how a signal says "try this load again" without the state holding a function.
export const LOADS = {
  sessions: { what: "your chats list", recheck: "load:sessions" },
  connectors: { what: "your connections", recheck: "load:connectors" },
  preferences: { what: "your preferences", recheck: "load:preferences" },
  modelSettings: { what: "your model settings", recheck: "load:modelSettings" },
} as const;

export type LoadName = keyof typeof LOADS;

export function loadFailure(load: LoadName, error: unknown): ChatError {
  const { what, recheck } = LOADS[load];
  if (error instanceof ServerUnreachableError) {
    return { message: `Can't reach the wicho server, so ${what} didn't load.`, kind: "transient", recheck };
  }
  return { message: error instanceof Error ? error.message : String(error), kind: "dismissible" };
}
