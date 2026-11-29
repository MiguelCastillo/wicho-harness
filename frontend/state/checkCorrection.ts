// The message the chat answer check adds when it asks for a correction
// (shared/harness/answerCheck.ts): a user message tagged with the check's
// result. The app wrote it, not the user, so it is drawn as a status line, and
// is never edited, resent or pinned as the user's own message. The checked
// reply carries the same tag, but it is the model's, so only a user message
// counts here. Pure, no React.
import type { ChatMessage } from "../../shared/types/index.ts";

export const isCheckCorrection = (m: Pick<ChatMessage, "role" | "answerCheck">) => m.role === "user" && !!m.answerCheck;
