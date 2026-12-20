import { Typography } from "@mui/material";
import type { Approval } from "../../../shared/types/index";

// Whether the prompt offers "Approve all commands in this session". The server
// says a command matches an ask rule by sending it with `dangerous` — the
// matched rule's label and reason, from the project's permissions file; the
// page doesn't look at the command itself, and there is no hardcoded list.
// With the mark, it is one time only.
export function offersSessionWide(approval: Approval): boolean {
  return approval.type === "command" && !approval.dangerous?.length;
}

// The reason a command always asks, as the server sent it. Draws nothing when
// the server sent no entries.
export default function DangerousNote({ approval }: { approval: Approval }) {
  if (approval.type !== "command" || !approval.dangerous?.length) return null;
  return (
    <Typography variant="body2" color="warning.main" component="div" role="note" sx={{ mb: 0.5, overflowWrap: "anywhere" }}>
      Always asks: {approval.dangerous.map((d) => `${d.label} (${d.description})`).join(" ")}
      {" "}It asks every time, even when the session approves all commands.
    </Typography>
  );
}