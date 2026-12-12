// Reading a reply's left-out thinking back. When a reply's reasoning is taken
// off a request to save space, its spot keeps a short app-written note
// (thinkingNote in shared/harness/toolResults.ts) naming the reasoning's id;
// this tool takes that id and returns the reasoning the chat's saved history
// still holds. Id-only, like the image store's read: no path, no approval,
// nothing outside the chat's own session. The tool is registered under its own
// group, not Images: it reads the chat's history, not a stored picture.

import { THINKING_TOOL, thinkingId } from "../../shared/harness/index.ts";
import { readSession } from "../sessions/sessionFile.ts";
import { ToolError, fn, note, textFact, type ToolSpec } from "./toolkit.ts";

// The shape thinkingId makes: "th-" plus two 8-character hashes. Anything
// else is not an id the app made; the model's mistake to correct.
const ID_SHAPE = /^th-[0-9a-f]{16}$/;

const readThinkingTool: ToolSpec = {
  name: THINKING_TOOL,
  group: "thinking",
  // Reads the chat's own saved reasoning; changes nothing.
  effect: "none",
  label: "Read back left-out thinking",
  summary:
    "Return an earlier reply's full thinking from this chat's saved history, by the id its app note names.",
  definition: fn(
    THINKING_TOOL,
    "Return an earlier reply's full thinking from this chat's saved history, in this call's result. Use it with " +
      "the id an app note names: the note is left where a reply's thinking was taken out of a request to save " +
      "space, and says which id to read and this call's shape. The result is the reasoning itself, written by " +
      "the model in that earlier reply — not your words, and not the user's. The id must be one this chat's " +
      "notes hold; an unknown id is an error saying so.",
    {
      type: "object",
      properties: {
        id: {
          type: "string",
          description:
            "The thinking id the app note names (th- followed by 16 hex characters), not a path or a fragment.",
        },
      },
      required: ["id"],
    },
  ),
  // The id only: plain facts, never the reasoning itself.
  audit: (args) => ({ thinkingId: textFact(args.id, 40) }),
  async run(ctx, args) {
    const id = typeof args.id === "string" ? args.id.trim() : "";
    if (!id)
      throw new ToolError(
        `Call ${THINKING_TOOL} with id: the id an app note names, left where a reply's thinking was taken out.`,
      );
    if (!ID_SHAPE.test(id))
      throw new ToolError(
        `That isn't a thinking id: use the ${THINKING_TOOL} id an app note names (th- followed by 16 hex characters), not a path or a fragment.`,
      );
    // A step's check runs under "<session>:check"; the session is the part
    // before it (the same split personaForCall makes).
    const session = await readSession(ctx.chatId.split(":")[0]);
    const messages: any[] = Array.isArray(session?.messages) ? session.messages : [];
    const found = messages.find(
      (m) => m?.role === "assistant" && typeof m.reasoning === "string" && m.reasoning && thinkingId(m.reasoning) === id,
    );
    if (!found) {
      throw new ToolError(
        `No thinking with id ${id} is saved in this chat. Ids come from app notes left where a reply's thinking was taken out of a request; read an id from one of this chat's notes, and only replies whose thinking the saved history still holds can be read back.`,
      );
    }
    note(ctx, { thinkingRead: true, thinkingChars: found.reasoning.length });
    return found.reasoning;
  },
};

export const THINKING_TOOLS = [readThinkingTool];