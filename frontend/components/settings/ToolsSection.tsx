import { type ReactNode, useEffect, useState } from "react";
import {
  Alert,
  Box,
  Button,
  CircularProgress,
  Divider,
  MenuItem,
  Paper,
  Stack,
  Switch,
  TextField,
  Typography,
} from "@mui/material";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import FolderOutlinedIcon from "@mui/icons-material/FolderOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import PublicOutlinedIcon from "@mui/icons-material/PublicOutlined";
import ChecklistOutlinedIcon from "@mui/icons-material/ChecklistOutlined";
import CheckCircleOutlineIcon from "@mui/icons-material/CheckCircleOutlined";
import {
  type SearchSettings,
  type TestResult,
  type ToolGroup,
  getPermissionsDefault,
  getSearchSettings,
  getTools,
  saveSearchSettings,
  setPermissionsDefault,
  setToolEnabled,
  setToolsEnabled,
  testSearchKey,
} from "../../../shared/api";
import type { RuleEffect } from "../../../shared/lib/permissions";
import SettingsOption from "../shared/SettingsOption";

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
  // The app-wide default permissions effect (Settings → Tools): drawn only
  // once the server has answered, like everything else here.
  const [permissionsDefault, setPermissionsDefaultState] = useState<RuleEffect | null>(null);
  const [permissionsError, setPermissionsError] = useState<string | null>(null);

  const reload = () =>
    getTools()
      .then(setState)
      .catch((e) => setError(e.message));

  const reloadPermissionsDefault = () =>
    getPermissionsDefault()
      .then((r) => setPermissionsDefaultState(r.effect))
      .catch((e) => setPermissionsError(e.message));

  useEffect(() => {
    reload();
    reloadPermissionsDefault();
  }, []);

  const changePermissionsDefault = (effect: RuleEffect) => {
    // Flip it right away; reload either confirms it or puts it back.
    setPermissionsDefaultState(effect);
    setPermissionsDefault(effect)
      .then(reloadPermissionsDefault)
      .catch((e) => setPermissionsError(e.message));
  };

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
        <Typography color="text.secondary">Things the model can do while it answers.</Typography>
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

      {permissionsError && (
        <Alert severity="error" onClose={() => setPermissionsError(null)}>
          {permissionsError}
        </Alert>
      )}

      {/* Drawn only once the server has answered, like the rest of this
          section. The default effect applies to what no rule of the project's
          permissions file covers; a project with no file, or a file that
          can't be used, always asks whatever this is. */}
      {permissionsDefault && (
        <Paper variant="outlined">
          <SettingsOption
            label="Default approvals"
            description={
              "What happens to a command or file change no rule of the project's permissions file covers. " +
              "Ask prompts you every time — the safe default. " +
              "Allow runs it without asking: anything no rule flags runs, including dangerous commands, " +
              "unless the project's rules file asks or denies them. " +
              "Deny refuses it. " +
              "A project with no rules file, and a rules file that can't be read or parsed, always ask whatever this is set to."
            }
            control={
              <TextField
                select
                size="small"
                value={permissionsDefault}
                onChange={(e) => changePermissionsDefault(e.target.value as RuleEffect)}
                sx={{ minWidth: "7rem" }}
                slotProps={{ select: { native: true }, htmlInput: { "aria-label": "Default approvals" } }}
              >
                <option value="ask">Ask</option>
                <option value="allow">Allow</option>
                <option value="deny">Deny</option>
              </TextField>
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
                    divider={i < g.tools.length - 1 || g.id === "web"}
                    label={t.name}
                    description={t.summary}
                    control={
                      <Switch
                        edge="end"
                        checked={t.enabled}
                        disabled={!state.enabled}
                        onChange={(e) => toggle(t.name, e.target.checked)}
                        slotProps={{ input: { "aria-label": `Allow ${t.name}` } }}
                      />
                    }
                  />
                ))}
                {/* Where web_search looks first, with Brave's key: a setting of
                    the tool, so it sits under the web group, in a row like the tools'. Its top
                    padding is a row's plus the gap a tool's name has above it, centered against the taller switch. */}
                {g.id === "web" && (
                  <Box sx={{ px: 2, pt: 2.4, pb: 1.5 }}>
                    <SearchSettingsPanel toolsOn={state.enabled} onToolsError={setError} />
                  </Box>
                )}
              </Stack>
            </Paper>
          );
        })
      )}
    </Stack>
  );
}

type SearchStatus = "checking" | TestResult;

// The web_search provider: which one the tool tries first, and Brave's key.
// The browser sees whether a key is set, never the key itself: typing replaces
// it, leaving the field empty keeps it, and "Remove saved key" drops it.
function SearchSettingsPanel({
  toolsOn,
  onToolsError,
}: {
  toolsOn: boolean;
  onToolsError: (message: string) => void;
}) {
  const [settings, setSettings] = useState<SearchSettings | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [test, setTest] = useState<SearchStatus | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    getSearchSettings()
      .then(setSettings)
      .catch((e) => onToolsError(e.message));
  }, []);

  const changeProvider = (provider: "duckduckgo" | "brave") => {
    setSettings((s) => s && { ...s, provider });
    setTest(null);
    saveSearchSettings({ provider })
      .then(setSettings)
      .catch((e) => onToolsError(e.message));
  };

  const saveKey = (input: { apiKey?: string; clearKey?: boolean }) => {
    setSaving(true);
    saveSearchSettings({ provider: settings?.provider ?? "duckduckgo", ...input })
      .then((s) => {
        setSettings(s);
        setApiKey("");
        setClearKey(false);
      })
      .catch((e) => onToolsError(e.message))
      .finally(() => setSaving(false));
  };

  const runTest = () => {
    setTest("checking");
    testSearchKey(apiKey.trim() || undefined)
      .catch((e): TestResult => ({ ok: false, error: e.message }))
      .then(setTest);
  };

  const hasKey = !!settings?.hasKey;

  return (
    <Box>
      <Typography
        variant="caption"
        color="text.secondary"
        sx={{ display: "block", mb: 0.5, letterSpacing: "0.04em" }}
      >
        OPTION FOR WEB SEARCH
      </Typography>
      <Stack spacing={1.5} sx={{ opacity: toolsOn ? 1 : 0.6 }}>
        <TextField
          select
          label="Search provider"
          value={settings?.provider ?? "duckduckgo"}
          disabled={!toolsOn}
          onChange={(e) => changeProvider(e.target.value as "duckduckgo" | "brave")}
          helperText={
            settings?.provider === "brave"
              ? "web_search tries Brave first and, if it fails, falls back to DuckDuckGo and says so."
              : "web_search uses DuckDuckGo. Pick Brave to try it first."
          }
        >
          <MenuItem value="duckduckgo">DuckDuckGo</MenuItem>
          <MenuItem value="brave">Brave (falls back to DuckDuckGo)</MenuItem>
        </TextField>
        {settings?.provider === "brave" && (
          <Stack spacing={1}>
            <TextField
              fullWidth
              label="Brave API key"
              type="password"
              autoComplete="off"
              disabled={!toolsOn || clearKey}
              placeholder={hasKey ? "Saved key kept. Type to replace it" : undefined}
              helperText={
                clearKey
                  ? "The saved key will be removed when you save."
                  : "From api-dashboard.search.brave.com. Stored only on this machine, never sent to the browser."
              }
              value={apiKey}
              onChange={(e) => {
                setApiKey(e.target.value);
                setTest(null);
              }}
            />
            {hasKey && (
              <Box sx={{ display: "flex", alignItems: "center", gap: 1 }}>
                <Typography variant="caption" color="text.secondary" sx={{ display: "flex", alignItems: "center", gap: 0.5 }}>
                  <CheckCircleOutlineIcon sx={{ fontSize: "1rem" }} />
                  A key is saved
                </Typography>
                <Button
                  size="small"
                  color={clearKey ? "primary" : "error"}
                  disabled={!toolsOn}
                  onClick={() => {
                    setClearKey(!clearKey);
                    setApiKey("");
                    setTest(null);
                  }}
                  sx={{ flexShrink: 0 }}
                >
                  {clearKey ? "Undo" : "Remove saved key"}
                </Button>
              </Box>
            )}
          </Stack>
        )}
        {settings?.provider === "brave" && (
          <Stack direction="row" spacing={1} sx={{ alignItems: "center", flexWrap: "wrap" }}>
            <Button
              variant="outlined"
              onClick={runTest}
              disabled={!toolsOn || test === "checking" || (clearKey && !apiKey.trim())}
            >
              {test === "checking" ? "Testing…" : "Test"}
            </Button>
            {(hasKey || apiKey.trim()) && (
              <Button
                variant="contained"
                disabled={!toolsOn || saving || !apiKey.trim()}
                onClick={() => saveKey({ apiKey: apiKey.trim() || undefined, clearKey })}
              >
                Save key
              </Button>
            )}
          </Stack>
        )}
        {test && test !== "checking" && (
          <Alert severity={test.ok ? "success" : "error"}>{test.ok ? "The key works." : test.error}</Alert>
        )}
      </Stack>
    </Box>
  );
}
