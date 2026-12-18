// How full the model's context window is, shared by the page (the meter under
// the Send button) and the server (which decides when to compact a chat).
// No React in this file.

import type { Usage } from "../types/index.ts";

// The share of the window at which the meter turns orange.
export const CONTEXT_WARN_AT = 0.8;
// The share at which the meter turns red.
export const CONTEXT_FULL_AT = 0.95;

// How much of the model's context the conversation fills. Past the limit
// llama.cpp drops the oldest tokens, so the model starts forgetting the
// beginning of the chat. 0 when either number is unknown.
export const contextShare = (usage: Usage | null | undefined, contextSize?: number) =>
  usage && contextSize ? usage.contextTokens / contextSize : 0;
