// The thinking setting a scripted bench request carries.
//   app: what the app sends (the connector decides; with Think on, a llama
//   model thinks on every request of a reply, background requests never)
//   on / off: the same value on every request, to see whether a change of this
//   setting between requests is what stops the server reusing its cache.
//   "on" now sends exactly what "app" sends; it stays so older bench
//   commands and result files keep their meaning.
// The reasoning effort is never written here: it is passed to the connector as
// the user's preference and the connector decides whether to send it, including
// which level applies when none is given (the app's default).
import { connection } from "../shared/connections/index.ts";
import type { Capabilities, Purpose } from "../shared/types/index.ts";

export type ThinkMode = "app" | "on" | "off";

export function isThinkMode(v: unknown): v is ThinkMode {
  return v === "app" || v === "on" || v === "off";
}

// "default" (or nothing) means no --effort was given, so the connector applies
// the app's own default: medium when the model's template lists it, otherwise
// nothing is sent. It used to mean "no effort sent at all" (the model's own
// level, xhigh on the Qwen test template); result files from before the app had
// a default (see docs/bench/*-summary.md) use the word that old way. To
// measure the old behaviour now, pass --effort xhigh: the prompt is identical.
export function effortLabel(effort: string | undefined): string {
  return effort ? effort : "default";
}

// What a request's fields say about thinking and effort, for saving per request.
// effort is null when none was sent (unlisted level, model without the app's default level, unknown template, or thinking off).
export function settingOf(fields: Record<string, unknown>): { thinking: boolean | null; effort: string | null } {
  const kw = fields.chat_template_kwargs as { enable_thinking?: unknown; reasoning_effort?: unknown } | undefined;
  return {
    thinking: typeof kw?.enable_thinking === "boolean" ? kw.enable_thinking : null,
    effort: typeof kw?.reasoning_effort === "string" ? kw.reasoning_effort : null,
  };
}

// `kind` is why the request is made (see Purpose): the connector turns thinking off for background
// calls whatever `think` says, so a scenario that mixes kinds passes it.
export function thinkFields(think: ThinkMode, round: number, effort?: string, caps?: Capabilities, kind: Purpose["kind"] = "reply"): Record<string, unknown> {
  if (think === "off") return { chat_template_kwargs: { enable_thinking: false } };
  const prefs = effort ? { reasoningEffort: effort } : {};
  return connection("llama").fields({ think: true }, { kind, round } as Purpose, caps, undefined, prefs) as Record<string, unknown>;
}
