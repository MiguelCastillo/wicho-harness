import { useState } from "react";
import { Alert, Box, Button, CircularProgress, Paper, Stack, Switch, Typography } from "@mui/material";
import OpenInNewIcon from "@mui/icons-material/OpenInNew";
import SettingsOption from "../shared/SettingsOption";
import { WIRE_HASH } from "../wire/WireViewer";
import { TRAJECTORY_HASH } from "../trajectory/TrajectoryViewer";
import { usePreferences } from "../../hooks/usePreferences";

export const RECORD_WIRE_LABEL = "Record model traffic";

// Settings → Dev: tools for looking into how wicho talks to model servers.
// The recording switch is the server's recordWire preference (off unless the
// settings file says true); the server does the recording
// (backend/platform/wireRecording.ts).
export default function DevSection() {
  const [error, setError] = useState<string | null>(null);
  const [prefs, set] = usePreferences(setError);

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Dev</Typography>
        <Typography color="text.secondary">Tools for looking into how wicho works.</Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!prefs ? (
        <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        <Paper variant="outlined">
          <SettingsOption
            divider
            label={RECORD_WIRE_LABEL}
            description="Records what wicho sends to models and what they send back, to help debug. Recordings are deleted after 3 days unless you mark one to keep. API keys and other secret headers are never saved."
            control={
              <Switch
                edge="end"
                checked={prefs.recordWire === true}
                onChange={(e) => set({ recordWire: e.target.checked })}
                slotProps={{ input: { "aria-label": RECORD_WIRE_LABEL } }}
              />
            }
          />
          <SettingsOption
            label="Recordings"
            description="Opens the recordings in a new tab: each request's model, parameters, system prompt, tools and messages, and its raw JSON."
            control={
              <Button size="small" variant="outlined" href={WIRE_HASH} target="_blank" rel="noopener" endIcon={<OpenInNewIcon fontSize="small" />}>
                Open viewer
              </Button>
            }
          />
        </Paper>
      )}

      {/* The trajectory view reads saved chats, not recordings, so it has a
          card of its own instead of sharing the recording card. */}
      <Paper variant="outlined">
        <SettingsOption
          label="Trajectory"
          description="Opens the trajectory view in a new tab: a chat's run as an ordered list of events, with plan steps, their status, and a strip of the run."
          control={
            <Button size="small" variant="outlined" href={TRAJECTORY_HASH} target="_blank" rel="noopener" endIcon={<OpenInNewIcon fontSize="small" />}>
              Open view
            </Button>
          }
        />
      </Paper>
    </Stack>
  );
}
