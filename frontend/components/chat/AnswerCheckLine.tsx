import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";
import FactCheckOutlinedIcon from "@mui/icons-material/FactCheckOutlined";
import type { ChatMessage } from "../../../shared/types/index";

// Where the chat answer check asked for a correction: one quiet line between
// the reply it checked (which stays where it streamed) and the corrected reply
// under it. The instruction sent to the model is not drawn; only what the check
// found.
export default function AnswerCheckLine({ message }: { message: ChatMessage }) {
  const fix = message.answerCheck?.fix?.trim();
  return (
    <Box sx={{ display: "flex", alignItems: "flex-start", gap: 0.75, color: "text.secondary" }} data-answer-check>
      <FactCheckOutlinedIcon fontSize="small" sx={{ mt: "0.1em" }} />
      <Typography variant="body2" color="text.secondary" sx={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>
        {fix ? `Check: ${fix}` : "Check asked for a correction"}
      </Typography>
    </Box>
  );
}
