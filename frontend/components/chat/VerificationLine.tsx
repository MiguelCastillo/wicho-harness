import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import type { ChatMessage } from "../../../shared/types/index";

// Where verification asked for a correction (the verification correction):
// one quiet line between the reply it verified (which stays where it streamed)
// and the corrected reply under it. The instruction sent to the model is not
// drawn; only what verification found. A progress check-in (a user message
// marked `checkIn`) is drawn as the same line, saying "Progress check-in"; its
// question to the model is not drawn either, and the model's answer is the
// bubble under it. The note after a round that ended with no text and no tool
// call (marked `retryNote`) is the same line, saying "Asked to continue".
export default function VerificationLine({ message }: { message: ChatMessage }) {
  const fix = message.answerCheck?.fix?.trim();
  const text = message.retryNote
    ? "Asked to continue"
    : message.checkIn
      ? "Progress check-in"
      : fix
        ? `Verification: ${fix}`
        : "Verification asked for a correction";
  const verification = !message.checkIn && !message.retryNote;
  return (
    <Box
      sx={{ display: "flex", alignItems: "flex-start", gap: 0.75, color: "text.secondary" }}
      data-verification={verification || undefined}
      data-checkin={message.checkIn}
      data-retry-note={message.retryNote}
    >
      <FactCheckOutlinedIcon fontSize="small" sx={{ mt: "0.1em" }} />
      <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {text}
      </Typography>
    </Box>
  );
}
