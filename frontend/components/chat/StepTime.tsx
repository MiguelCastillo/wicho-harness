import { Tooltip, Typography } from "@mui/material";
import { formatSeconds } from "../../lib/stepFormat";
import type { StepStats } from "../../../shared/types/index";

// A step's duration, right-aligned next to its expander arrow; hovering it
// shows the details (token counts). One copy, used by the steps rows: the
// reasoning row, the tool-call row and the reply's own footer.
export default function StepTime({ stats, detail }: { stats?: StepStats; detail: (s: StepStats) => string }) {
  if (!stats) return null;
  return (
    <Tooltip title={detail(stats)}>
      <Typography variant="caption" color="text.secondary" sx={{ ml: "auto", pl: 2, flexShrink: 0, alignSelf: "center" }}>
        {formatSeconds(stats.ms)}
      </Typography>
    </Tooltip>
  );
}