// The request readers the wires offer the wire recordings viewer: each turns a
// request body its own wire sends into the same plain view (model, parameters,
// system prompt, tools, messages in order with the thinking sent back), so the
// page draws one shape and never reads a vendor's field itself. Pure: no
// React, no I/O, no SDK, like the stream readers in tap.ts.

// One piece of a message, in the order the request has them.
export type ViewPart =
  | { kind: "text"; text: string; cached?: true }
  // Earlier thinking sent back. `signed`: it carries a signature (Claude's
  // replies; llama.cpp signs nothing).
  | { kind: "thinking"; text: string; signed: boolean; cached?: true }
  // Thinking sent back that the provider encrypted: no words to show.
  | { kind: "redactedThinking"; cached?: true }
  // `input` is the call's arguments as sent: pretty JSON, or the raw string
  // when it isn't JSON.
  | { kind: "toolCall"; id: string; name: string; input: string; cached?: true }
  | { kind: "toolResult"; id: string; text: string; isError: boolean; images: number; cached?: true }
  | { kind: "image"; mediaType: string; cached?: true }
  // A block this reader doesn't know, as its JSON.
  | { kind: "other"; type: string; json: string; cached?: true };

export interface ViewMessage {
  role: string;
  parts: ViewPart[];
}

export interface ViewTool {
  name: string;
  description: string;
  // The input schema as pretty JSON.
  schema: string;
}

export interface RequestView {
  // Which wire read it, in words for the page.
  wire: string;
  model: string | null;
  // Every other top-level field (stream, max_tokens, temperature, thinking,
  // ...), its value as JSON, in the body's order.
  params: { name: string; value: string }[];
  system: ViewPart[];
  tools: ViewTool[];
  messages: ViewMessage[];
}

const pretty = (v: unknown) => JSON.stringify(v, null, 2) ?? String(v);
const str = (v: unknown) => (typeof v === "string" ? v : "");
const obj = (v: unknown): Record<string, any> => (v && typeof v === "object" && !Array.isArray(v) ? (v as Record<string, any>) : {});

// A call's arguments sent as a JSON string (Chat Completions) or an object
// (Messages), shown as pretty JSON either way, or as sent when not JSON.
function argumentsText(v: unknown): string {
  if (typeof v !== "string") return pretty(v ?? {});
  try {
    return pretty(JSON.parse(v));
  } catch {
    return v;
  }
}

function params(body: Record<string, any>, skip: string[]): RequestView["params"] {
  return Object.entries(body)
    .filter(([k]) => !skip.includes(k))
    .map(([name, v]) => ({ name, value: typeof v === "string" ? v : JSON.stringify(v) }));
}

// --- Messages (/v1/messages): Anthropic's shape, which llama.cpp also serves.

function messagesBlock(b: unknown): ViewPart {
  const block = obj(b);
  const cached = block.cache_control ? ({ cached: true } as const) : {};
  switch (block.type) {
    case "text":
      return { kind: "text", text: str(block.text), ...cached };
    case "thinking":
      return { kind: "thinking", text: str(block.thinking), signed: str(block.signature) !== "", ...cached };
    case "redacted_thinking":
      return { kind: "redactedThinking", ...cached };
    case "tool_use":
      return { kind: "toolCall", id: str(block.id), name: str(block.name), input: argumentsText(block.input), ...cached };
    case "tool_result": {
      const content = typeof block.content === "string" ? [{ type: "text", text: block.content }] : Array.isArray(block.content) ? block.content : [];
      const text = content
        .filter((c: any) => c?.type === "text")
        .map((c: any) => str(c.text))
        .join("\n");
      const images = content.filter((c: any) => c?.type === "image").length;
      return { kind: "toolResult", id: str(block.tool_use_id), text, isError: block.is_error === true, images, ...cached };
    }
    case "image":
      return { kind: "image", mediaType: str(obj(block.source).media_type) || "image", ...cached };
    default:
      return { kind: "other", type: String(block.type ?? "unknown"), json: pretty(b), ...cached };
  }
}

const messagesContent = (c: unknown): ViewPart[] =>
  typeof c === "string" ? [{ kind: "text", text: c }] : Array.isArray(c) ? c.map(messagesBlock) : [];

export function messagesRequestView(raw: unknown): RequestView {
  const body = obj(raw);
  return {
    wire: "Messages",
    model: typeof body.model === "string" ? body.model : null,
    params: params(body, ["model", "system", "tools", "messages"]),
    system: messagesContent(body.system),
    tools: (Array.isArray(body.tools) ? body.tools : []).map((t: unknown) => {
      const tool = obj(t);
      return { name: str(tool.name) || String(tool.type ?? ""), description: str(tool.description), schema: pretty(tool.input_schema ?? {}) };
    }),
    messages: (Array.isArray(body.messages) ? body.messages : []).map((m: unknown) => ({
      role: str(obj(m).role) || "unknown",
      parts: messagesContent(obj(m).content),
    })),
  };
}

// --- Chat Completions (/v1/chat/completions): OpenAI's shape, as llama.cpp
// serves it. Earlier thinking goes back as an assistant message's
// reasoning_content; the system prompt is the leading system messages.

function completionsContent(c: unknown): ViewPart[] {
  if (typeof c === "string") return c === "" ? [] : [{ kind: "text", text: c }];
  if (!Array.isArray(c)) return [];
  return c.map((p): ViewPart => {
    const part = obj(p);
    if (part.type === "text") return { kind: "text", text: str(part.text) };
    if (part.type === "image_url") {
      const url = str(obj(part.image_url).url);
      return { kind: "image", mediaType: url.match(/^data:([^;,]+)/)?.[1] ?? "image" };
    }
    return { kind: "other", type: String(part.type ?? "unknown"), json: pretty(p) };
  });
}

function completionsMessage(m: unknown): ViewMessage {
  const msg = obj(m);
  const role = str(msg.role) || "unknown";
  if (role === "tool") {
    const parts = completionsContent(msg.content);
    const text = parts.map((p) => (p.kind === "text" ? p.text : "")).filter(Boolean).join("\n");
    const images = parts.filter((p) => p.kind === "image").length;
    return { role, parts: [{ kind: "toolResult", id: str(msg.tool_call_id), text, isError: false, images }] };
  }
  const parts: ViewPart[] = [];
  if (typeof msg.reasoning_content === "string") parts.push({ kind: "thinking", text: msg.reasoning_content, signed: false });
  parts.push(...completionsContent(msg.content));
  for (const call of Array.isArray(msg.tool_calls) ? msg.tool_calls : []) {
    const fn = obj(obj(call).function);
    parts.push({ kind: "toolCall", id: str(obj(call).id), name: str(fn.name), input: argumentsText(fn.arguments) });
  }
  return { role, parts };
}

export function completionsRequestView(raw: unknown): RequestView {
  const body = obj(raw);
  const all = (Array.isArray(body.messages) ? body.messages : []).map(completionsMessage);
  let lead = 0;
  while (lead < all.length && (all[lead].role === "system" || all[lead].role === "developer")) lead++;
  return {
    wire: "Chat Completions",
    model: typeof body.model === "string" ? body.model : null,
    params: params(body, ["model", "tools", "messages"]),
    system: all.slice(0, lead).flatMap((m: ViewMessage) => m.parts),
    tools: (Array.isArray(body.tools) ? body.tools : []).map((t: unknown) => {
      const fn = obj(obj(t).function);
      return { name: str(fn.name), description: str(fn.description), schema: pretty(fn.parameters ?? {}) };
    }),
    messages: all.slice(lead),
  };
}

// The reader for a request path (the paths tapForPath knows), or undefined
// for a path whose body no wire reads.
export function requestViewForPath(path: string): ((body: unknown) => RequestView) | undefined {
  if (path === "/v1/messages") return messagesRequestView;
  if (path === "/v1/chat/completions") return completionsRequestView;
  return undefined;
}
