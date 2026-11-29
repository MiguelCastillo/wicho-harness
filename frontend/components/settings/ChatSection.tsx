import { useState } from "react";
import {
  Alert,
  Box,
  CircularProgress,
  FormControl,
  FormControlLabel,
  FormLabel,
  Paper,
  Radio,
  RadioGroup,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import type { Preferences } from "../../../shared/api";
import { usePreferences } from "../../hooks/usePreferences";
import { setShowSteps, useShowSteps } from "../../state/showSteps";
import { setScrollMode, useScrollMode, type ScrollMode } from "../../scroll/scrollMode";

// Display options for the chat screen. Add a row to OPTIONS for each new
// boolean preference.
const OPTIONS: { key: Exclude<keyof Preferences, "reasoningEffort">; label: string; summary: string }[] = [
  {
    key: "showContextMeter",
    label: "Show context meter",
    summary:
      "Show how much context is left under the Send button. Click it for token counts and speed.",
  },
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
  {
    key: "checkChatAnswers",
    label: "Check chat answers",
    summary:
      "A second look checks each chat reply against the question and what was read, and asks for one correction when it finds a problem.",
  },
];

export default function ChatSection() {
  const [error, setError] = useState<string | null>(null);
  const [prefs, set] = usePreferences(setError);
  const showSteps = useShowSteps();
  const scrollMode = useScrollMode();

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
            {/* Also kept in this browser (see scrollMode.ts). */}
            <Box sx={{ px: 2, py: 1.5, borderBottom: 1, borderColor: "divider" }}>
              <FormControl>
                <FormLabel id="scroll-mode-label" sx={{ color: "text.primary" }}>
                  When I send a message
                </FormLabel>
                <RadioGroup
                  aria-labelledby="scroll-mode-label"
                  value={scrollMode}
                  onChange={(e) => setScrollMode(e.target.value as ScrollMode)}
                >
                  <FormControlLabel
                    value="follow"
                    control={<Radio />}
                    label={
                      <>
                        <Typography>Keep newest text in view</Typography>
                        <Typography variant="body2" color="text.secondary">
                          The chat scrolls smoothly down as the reply grows. Scroll up to stop it; the arrow brings it back.
                        </Typography>
                      </>
                    }
                  />
                  <FormControlLabel
                    value="pin"
                    control={<Radio />}
                    label={
                      <>
                        <Typography>Move my message to the top</Typography>
                        <Typography variant="body2" color="text.secondary">
                          Your message sits under the top bar and the reply fills in below it, without the page moving.
                        </Typography>
                      </>
                    }
                  />
                </RadioGroup>
              </FormControl>
            </Box>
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
