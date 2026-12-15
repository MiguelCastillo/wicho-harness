import Typography from "@mui/material/Typography";
import type { ChatMessage } from "../../../shared/types/index";

// Under a reply whose round ended its reasoning with no text and no tool call
// (marked `endedEmpty` by the turn loop): the round stays as it streamed, its
// thinking in its steps row, and is never sent to the model. `retried` when
// the loop's note follows it (the request was sent again without it); the
// second such round in a reply is not retried, and the reply stopped. Nothing
// for any other reply.
export default function EndedEmptyNote({ parts, retried }: { parts: ChatMessage[]; retried?: boolean }) {
  if (!parts.some((p) => p.role === "assistant" && p.endedEmpty)) return null;
  return (
    <Typography variant="caption" color="text.secondary" data-ended-empty>
      {retried ? "Ended without a tool call or a reply, so it was asked again" : "Ended without a tool call or a reply again, so the reply stopped"}
    </Typography>
  );
}
