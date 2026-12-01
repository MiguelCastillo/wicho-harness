// The verification correction: the message verification adds when it asks
// for a correction (shared/harness/verification.ts), a user message tagged with
// the verification result. The app wrote it, not the user, so it is drawn as a status line, and
// is never edited, resent or pinned as the user's own message. The checked
// reply carries the same tag, but it is the model's, so only a user message
// counts here. Pure, no React.
import type { ChatMessage } from "../../shared/types/index.ts";

export const isVerificationCorrection = (m: Pick<ChatMessage, "role" | "answerCheck">) => m.role === "user" && !!m.answerCheck;
