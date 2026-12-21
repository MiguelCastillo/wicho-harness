import { useState } from "react";
import {
  Alert,
  Box,
  CircularProgress,
  Paper,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import type { Preferences } from "../../../shared/api";
import { usePreferences } from "../../hooks/usePreferences";
import { setShowSteps, useShowSteps } from "../../state/showSteps";

// Display options for the chat screen. Add a row to OPTIONS for each new
// boolean preference.
const OPTIONS: { key: Exclude<keyof Preferences, "reasoningEffort" | "answerVerification" | "stepCheck" | "smartTrimming" | "recordWire">; label: string; summary: string }[] = [
  {
    key: "renderMarkdown",
    label: "Render Markdown",
    summary:
      "Show formatting in messages (bold, lists, tables, code blocks with a Copy button), yours and the model's. Off shows the raw text, ** and backticks included.",
  },
  {
    key: "showModelName",
    label: "Show model name",
    summary: "Show which model wrote each reply, in the line under it with the time and speed. Off hides the name; the reply still remembers it.",
  },
];

export default function ChatSection() {
  const [error, setError] = useState<string | null>(null);
  const [prefs, set] = usePreferences(setError);
  const showSteps = useShowSteps();

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Chat</Typography>
        <Typography color="text.secondary">How the chat screen looks.</Typography>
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
          <Stack>
            {/* Kept in this browser, not in the settings file, so the page knows it
                before it draws a reply (see showSteps.ts). */}
            <SettingsOption
              divider
              label="Show steps"
              description="Show each round's steps (thinking and tool calls) as a line under its text. Off shows only the text, the answer, and the live line at the bottom while a reply runs. Saved in this browser, so each device has its own; off until you turn it on."
              control={
                <Switch
                  edge="end"
                  checked={showSteps}
                  onChange={(e) => setShowSteps(e.target.checked)}
                  slotProps={{ input: { "aria-label": "Show steps" } }}
                />
              }
            />
            {OPTIONS.map((o, i) => (
              <SettingsOption
                key={o.key}
                divider={i < OPTIONS.length - 1}
                label={o.label}
                description={o.summary}
                control={
                  <Switch
                    edge="end"
                    checked={prefs[o.key]}
                    onChange={(e) => set({ [o.key]: e.target.checked })}
                    slotProps={{ input: { "aria-label": o.label } }}
                  />
                }
              />
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
