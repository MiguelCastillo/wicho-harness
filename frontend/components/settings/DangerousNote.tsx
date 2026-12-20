import { Typography } from "@mui/material";
import type { Approval } from "../../../shared/types/index";

// The reason a command always asks, as the server sent it. Draws nothing when
// the server sent no entries. The server sets the mark from the project's
// permissions rules — a command matching an ask rule carries the rule's label
// and reason; the page doesn't look at the command itself, and there is no
// hardcoded list. Such a command asks every time.
export default function DangerousNote({ approval }: { approval: Approval }) {
  if (approval.type !== "command" || !approval.dangerous?.length) return null;
  return (
    <Typography variant="body2" color="warning.main" component="div" role="note" sx={{ mb: 0.5, overflowWrap: "anywhere" }}>
      Always asks: {approval.dangerous.map((d) => `${d.label} (${d.description})`).join(" ")}
      {" "}It asks every time.
    </Typography>
  );
}