// The thinking setting a scripted bench request carries.
//   app: what the app sends (the connector decides, by round)
//   on / off: the same value on every request, to see whether a change of this
//   setting between requests is what stops the server reusing its cache.
import { connection } from "../src/connections/index.ts";

export type ThinkMode = "app" | "on" | "off";

export function isThinkMode(v: unknown): v is ThinkMode {
  return v === "app" || v === "on" || v === "off";
}

export function thinkFields(think: ThinkMode, round: number): Record<string, unknown> {
  if (think === "on") return { chat_template_kwargs: { enable_thinking: true } };
  if (think === "off") return { chat_template_kwargs: { enable_thinking: false } };
  return connection("llama").fields({ think: true }, { kind: "reply", round }) as Record<string, unknown>;
}
