// Which message the up arrow can take back to edit. Pure, no React.

import type { ChatMessage, ImageRef } from "../../shared/types/index.ts";
import { isAside } from "../../shared/harness/index.ts";
import { isAppWritten } from "./verificationCorrection.ts";

export interface EditableMessage {
  // Position in the messages array.
  index: number;
  text: string;
  // The images the message was sent with; kept when it is replaced.
  images: ImageRef[];
}

// The last message the user sent in the chat itself: not a side question, not
// a prompt a plan step made, not the request for a compaction summary, not the
// verification correction or a check-in. Null while a plan runs or a reply streams (the
// user would be cutting a turn that is still going), or when there is none.
export function lastEditable(
  messages: ChatMessage[],
  planRunning: boolean,
  replyRunning: boolean,
): EditableMessage | null {
  if (planRunning || replyRunning) return null;
  for (let index = messages.length - 1; index >= 0; index--) {
    const m = messages[index];
    if (m.role !== "user" || isAside(m) || m.planStep || m.compaction || isAppWritten(m)) continue;
    return { index, text: m.content, images: m.images ?? [] };
  }
  return null;
}
