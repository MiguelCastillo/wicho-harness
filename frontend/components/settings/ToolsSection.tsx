import { type ReactNode, useEffect, useState } from "react";
import {
  Alert,
  Box,
  CircularProgress,
  Divider,
  Paper,
  Stack,
  Switch,
  Typography,
} from "@mui/material";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import PublicOutlinedIcon from "@mui/icons-material/PublicOutlined";
import ChecklistOutlinedIcon from "@mui/icons-material/ChecklistOutlined";
import { type ToolGroup, getTools, setToolEnabled, setToolsEnabled } from "../../../shared/api";
import SettingsOption from "../shared/SettingsOption";
import { usePreferences } from "../../hooks/usePreferences";
import DangerousCommandsSection from "./DangerousCommandsSection";

// Per-group icons; groups not listed here get a generic one.
const GROUP_UI: Record<string, { icon: ReactNode }> = {
  plan: { icon: <ChecklistOutlinedIcon /> },
  disk: { icon: <FolderOutlinedIcon /> },
  write: { icon: <EditOutlinedIcon /> },
  terminal: { icon: <TerminalOutlinedIcon /> },
  web: { icon: <PublicOutlinedIcon /> },
};

export default function ToolsSection() {
  const [state, setState] = useState<{ enabled: boolean; groups: ToolGroup[] } | null>(null);
  const [error, setError] = useState<string | null>(null);
  // For the plan's own option (see FRESH_STEPS), kept with the Preferences
  // because it is a setting of how chat runs, not of one tool.
  const [prefs, set] = usePreferences(setError);

  const reload = () =>
    getTools()
      .then(setState)
      .catch((e) => setError(e.message));

  useEffect(() => {
    reload();
  }, []);

  const toggle = (name: string, enabled: boolean) => {
    // Flip it right away; reload either confirms it or puts it back.
    setState(
      (s) =>
        s && {
          ...s,
          groups: s.groups.map((g) => ({ ...g, tools: g.tools.map((t) => (t.name === name ? { ...t, enabled } : t)) })),
        },
    );
    setToolEnabled(name, enabled)
      .catch((e) => setError(e.message))
      .finally(reload);
  };

  // The plan's own option only matters while plans can be made.
  const planToolOn = !!state?.groups.some((g) => g.tools.some((t) => t.name === "update_plan" && t.enabled));

  const toggleAll = (enabled: boolean) => {
    setState((s) => s && { ...s, enabled });
    setToolsEnabled(enabled)
      .catch((e) => setError(e.message))
      .finally(reload);
  };

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Tools</Typography>
        <Typography color="text.secondary">
          Things the model can do while it answers. It gets every tool that is on here.
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {state && (
        <Paper variant="outlined">
          <SettingsOption
            label="Use tools"
            description={
              state.enabled
                ? "The model can use the tools that are on below."
                : "Off: chat runs without tools. The choices below are kept for when you turn it back on."
            }
            control={
              <Switch
                edge="end"
                checked={state.enabled}
                onChange={(e) => toggleAll(e.target.checked)}
                slotProps={{ input: { "aria-label": "Use tools" } }}
              />
            }
          />
        </Paper>
      )}

      {!state ? (
        <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        state.groups.map((g) => {
          const ui = GROUP_UI[g.id];
          return (
            <Paper key={g.id} variant="outlined" sx={{ opacity: state.enabled ? 1 : 0.5 }}>
              <Stack direction="row" spacing={1.5} sx={{ p: 2, alignItems: "flex-start" }}>
                <Box sx={{ color: "text.secondary", pt: 0.25 }}>{ui?.icon ?? <BuildOutlinedIcon />}</Box>
                <Box>
                  <Typography variant="h6" sx={{ lineHeight: 1.3 }}>
                    {g.label}
                  </Typography>
                  <Typography variant="body2" color="text.secondary">
                    {g.description}
                  </Typography>
                </Box>
              </Stack>


              <Divider />
              <Stack>
                {g.tools.map((t, i) => (
                  <SettingsOption
                    key={t.name}
                    divider={i < g.tools.length - 1}
                    label={
                      <>
                        {t.label}
                        <Typography
                          component="span"
                          variant="caption"
                          color="text.secondary"
                          sx={{ ml: 1, fontFamily: "monospace" }}
                        >
                          {t.name}
                        </Typography>
                      </>
                    }
                    description={t.summary}
                    control={
                      <Switch
                        edge="end"
                        checked={t.enabled}
                        disabled={!state.enabled}
                        onChange={(e) => toggle(t.name, e.target.checked)}
                        slotProps={{ input: { "aria-label": `Allow ${t.label}` } }}
                      />
                    }
                  />
                ))}
                {/* Plan behaviour, not a tool, so it sits under the plan's tool, in a
                    panel of its own that says whose option it is. */}
                {g.id === "plan" && prefs && (
                  <Box sx={{ pt: 0, pb: 2 }}>
                    <Box sx={{ border: 1, borderColor: "divider", borderRadius: 1, bgcolor: "action.hover", p: 1.5 }}>
                      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mb: 0.5, letterSpacing: "0.04em" }}>
                        OPTION FOR PLAN TASKS
                      </Typography>
                      <Box sx={{ opacity: planToolOn ? 1 : 0.6 }}>
                        <SettingsOption
                          label="Fresh context for each plan step"
                          description="Each step of a plan sends the model only the request, the plan, the files earlier steps changed and the step's own work, not the whole session, so long plans don't fill the context. The session keeps everything. Off sends it all, as before. Here for testing; it will become the only way."
                          control={
                            <Switch
                              edge="end"
                              checked={prefs.freshPlanSteps}
                              disabled={!state.enabled || !planToolOn}
                              onChange={(e) => set({ freshPlanSteps: e.target.checked })}
                              slotProps={{ input: { "aria-label": "Fresh context for each plan step" } }}
                            />
                          }
                        />
                      </Box>
                    </Box>
                  </Box>
                )}
              </Stack>
            </Paper>
          );
        })
      )}
      <DangerousCommandsSection />
    </Stack>
  );
}
