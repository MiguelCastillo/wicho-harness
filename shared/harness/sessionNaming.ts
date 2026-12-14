// Ask the model to name the conversation so far (3-6 words), and parse its
// reply. Called once after the first successful reply.

import type { Host } from "./host.ts";
import type { Api, Kind, ChatMessage, StreamDelta } from "../types/index.ts";

// Build the prompt the model receives to name the conversation.
export function namingPrompt(messages: ChatMessage[]): string {
  // Show the last few messages so the model can see what the conversation
  // is about. The first user message is the session title source.
  const recent = messages.slice(-10);
  const text = recent.map((m) => `${m.role}: ${m.content}`).join("\n\n");
  // Ask for a fixed JSON shape instead of free text: a model that echoes the
  // prompt then fails to parse instead of having its echo stored as the title.
  return `Give this conversation a short name of 3 to 6 words. Reply with only a JSON object in this exact shape, and nothing else:\n\n{"name": "your 3 to 6 word name here"}\n\nConversation so far:\n${text}`;
}

// Parse the model's answer: take the first {...} object in it (code fences
// ignored), read its "name" field, and trim it. As a backstop against a model
// that echoes the prompt, a name that also appears in the prompt text is
// rejected. Returns null when nothing usable is found — a null name leaves the
// chat's title as the first message, never garbage.
export function parseNamingAnswer(answer: string, prompt?: string): string | null {
  return parseNaming(answer, prompt).name;
}

// Why an answer parsed to no name. Plain facts for the log, never the answer's
// own text (the server's log keeps no prompt or reply).
export type NamingRefusal = "empty" | "no-json" | "no-name" | "echo";

// The same parse as parseNamingAnswer, plus the reason when there is no name,
// so the caller can leave a trace of why the naming step bailed.
function parseNaming(answer: string, prompt?: string): { name: string | null; reason?: NamingRefusal } {
  // Fences are noise; drop them so a fenced JSON block parses like a bare one.
  const unfenced = answer.replace(/```/g, " ");
  if (unfenced.trim().length === 0) return { name: null, reason: "empty" };

  // Take the first {...} object in the answer.
  const obj = firstJsonObject(unfenced);
  if (obj === null) return { name: null, reason: "no-json" };

  const name = (obj as Record<string, unknown>).name;
  if (typeof name !== "string") return { name: null, reason: "no-name" };
  const trimmed = name.trim();
  if (trimmed.length === 0) return { name: null, reason: "no-name" };

  // Backstop: if the name is a piece of the prompt itself, the model echoed
  // the prompt instead of naming the conversation.
  if (prompt && prompt.toLowerCase().includes(trimmed.toLowerCase())) return { name: null, reason: "echo" };

  return { name: trimmed };
}

// Find the first {...} object in text and parse it leniently: from the first
// "{" to its matching "}", falling back to the rest of the text when the
// braces are unbalanced. Returns null when there is no brace or nothing parses.
function firstJsonObject(text: string): unknown | null {
  const start = text.indexOf("{");
  if (start === -1) return null;

  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "{") depth++;
    else if (text[i] === "}") {
      depth--;
      if (depth === 0) {
        try {
          return JSON.parse(text.slice(start, i + 1));
        } catch {
          return null;
        }
      }
    }
  }
  // Unbalanced braces: try parsing from "{" to the end of the text.
  try {
    return JSON.parse(text.slice(start));
  } catch {
    return null;
  }
}

// Ask the model to name the conversation, stream its reply, and parse the
// result. Returns the parsed name or null when the request fails. The naming
// step never fails the reply it follows: when it bails (the call failed, or
// the answer did not parse) the `trace` callback, if given, gets one plain
// set of facts about why, so a silent skip can be found afterwards (the
// server's log; see RunnerHandle.logEvent). Nothing of the prompt or the
// answer's text goes in.
export async function askForSessionName(
  host: Pick<Host, "streamChat">,
  messages: ChatMessage[],
  connectorId: string,
  model: string,
  signal: AbortSignal,
  api?: Api,
  kind?: Kind,
  trace?: (fields: Record<string, unknown>) => void,
): Promise<string | null> {
  const prompt = namingPrompt(messages);
  const fullAnswer: string[] = [];
  try {
    await host.streamChat(
      {
        connectorId,
        kind,
        api,
        model,
        messages: [{ role: "user", content: prompt }],
        // One-shot, with no settings of the model's.
        purpose: { kind: "background" },
        tools: [],
      },
      (d: StreamDelta) => {
        if (d.content) fullAnswer.push(d.content);
      },
      signal,
    );
  } catch (e) {
    trace?.({ result: "error", error: String((e as Error)?.message ?? e) });
    return null;
  }
  const answer = fullAnswer.join("");
  const parsed = parseNaming(answer, prompt);
  if (parsed.name === null) {
    trace?.({ result: "unparsed", reason: parsed.reason, answerChars: answer.length });
    return null;
  }
  return parsed.name;
}
