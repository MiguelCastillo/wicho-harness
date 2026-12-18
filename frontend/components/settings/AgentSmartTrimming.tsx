import { Box, Paper, Switch, Typography } from "@mui/material";
import SettingsOption from "../shared/SettingsOption";

export const SMART_TRIMMING_LABEL = "Smart trimming";

// Settings → Agent: the smartTrimming preference, one setting for chat replies
// and plan steps alike. It only draws the value the server answered with; the
// caller draws nothing until that answer has arrived, and a value that isn't
// a boolean (a server from before the setting) draws nothing either. The
// server copies the value into a run when it starts, so a change applies from
// the next reply or plan run.
export default function AgentSmartTrimming({
  on,
  onChange,
}: {
  on: boolean;
  onChange: (on: boolean) => void;
}) {
  return (
    <Box data-testid="agent-smart-trimming">
      <Typography variant="h6">Context</Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        How chats and plan steps stay within the model's window as they grow.
      </Typography>
      <Paper variant="outlined">
        <SettingsOption
          label={SMART_TRIMMING_LABEL}
          description="Once a request reaches 80% of the model's window (160k tokens at most), old tool results and thinking are trimmed to short notes, back down to 40% (80k at most). Turned off, requests keep everything. Either way, compaction always happens when a request would reach 92% of the window. Applies from the next reply or plan run."
          control={
            <Switch
              edge="end"
              checked={on}
              onChange={(e) => onChange(e.target.checked)}
              slotProps={{ input: { "aria-label": SMART_TRIMMING_LABEL } }}
            />
          }
        />
      </Paper>
    </Box>
  );
}
