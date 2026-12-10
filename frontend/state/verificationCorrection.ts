// The verification correction: the message verification adds when it asks
// for a correction (shared/harness/verification.ts), a user message tagged with
// the verification result. The app wrote it, not the user, so it is drawn as a status line, and
// is never edited, resent or pinned as the user's own message. The checked
// reply carries the same tag, but it is the model's, so only a user message
// counts here. Pure, no React.
import type { ChatMessage } from "../../shared/types/index.ts";
import { CHECKIN_RESUME } from "../../shared/harness/index.ts";

export const isVerificationCorrection = (m: Pick<ChatMessage, "role" | "answerCheck">) => m.role === "user" && !!m.answerCheck;

// The progress check-in (shared/harness/checkIn.ts): a user message marked
// `checkIn` that the turn loop adds when it is time to take stock. Also the
// app's, so it is drawn as the same status line ("Progress check-in") and is
// never edited, resent or pinned. The short "go on" message the loop adds after
// a text-only answer carries the same mark but tells the user nothing, so it
// is not drawn.
export const isCheckIn = (m: Pick<ChatMessage, "role" | "checkIn">) => m.role === "user" && !!m.checkIn;
export const isCheckInResume = (m: Pick<ChatMessage, "role" | "checkIn" | "content">) => isCheckIn(m) && m.content === CHECKIN_RESUME;

// A user message the app wrote, not the user: the verification correction or a check-in.
export const isAppWritten = (m: Pick<ChatMessage, "role" | "answerCheck" | "checkIn">) => isVerificationCorrection(m) || isCheckIn(m);
