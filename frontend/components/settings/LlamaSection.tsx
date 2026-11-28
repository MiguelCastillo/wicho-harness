import { useState } from "react";
import { Alert, Box, CircularProgress, Paper, Stack, Switch, TextField, Typography } from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import { preferenceRowsFor } from "../../../shared/connections";
import { usePreferences } from "../../hooks/usePreferences";
import { useConnectorKinds } from "../../hooks/useConnectorKinds";
import { useRowLevels } from "../../hooks/useEffortLevels";

// Options for llama.cpp servers. The rows come from the llama connector
// (shared/connections/llama.ts); this page only draws the rows of the connector
// kinds the user has, so a later llama option needs no change here.
export default function LlamaSection() {
  const [error, setError] = useState<string | null>(null);
  const [prefs, set] = usePreferences(setError);
  const kinds = useConnectorKinds();
  const allRows = preferenceRowsFor(kinds ?? []);
  // A choice row (one with `levels`) offers what the models' profiles list.
  // The levels are asked for the first such row; with none listed it is not drawn.
  const choiceRow = allRows.find((r) => r.levels);
  const levels = useRowLevels(choiceRow);
  const rows = allRows.filter((r) => !r.levels || (r === choiceRow && levels.length > 0));

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Llama</Typography>
        <Typography color="text.secondary">Options for llama.cpp servers.</Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {!prefs || !kinds ? (
        <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        <Paper variant="outlined">
          <Stack>
            {rows.map((r, i) => (
              <SettingsOption
                key={r.key}
                label={r.label}
                description={r.description}
                divider={i < rows.length - 1}
                control={
                  r.levels ? (
                    <TextField
                      select
                      size="small"
                      sx={{ minWidth: "8rem" }}
                      // A saved level this model list lacks shows as not set (nothing is sent for it).
                      value={levels.includes(String(prefs[r.key] ?? "")) ? String(prefs[r.key]) : ""}
                      onChange={(e) => set({ [r.key]: e.target.value })}
                      slotProps={{ select: { native: true }, htmlInput: { "aria-label": r.label } }}
                    >
                      {/* The first option (value "") means "nothing saved". What that
                          does is the connector's call, and the row says so as data:
                          if the row has a default level and the models offer it, the
                          connector uses it, so the option names it. Otherwise nothing
                          is sent and the model uses its own setting, so it reads
                          "Not set". Choosing it saves "" in both cases; the default is
                          never written into the saved settings. */}
                      <option value="">
                        {r.defaultLevel && levels.includes(r.defaultLevel) ? `Default (${r.defaultLevel})` : "Not set"}
                      </option>
                      {levels.map((l) => (
                        <option key={l} value={l}>
                          {l}
                        </option>
                      ))}
                    </TextField>
                  ) : (
                    <Switch
                      edge="end"
                      checked={prefs[r.key as "sendThinkingBack" | "thinkAllSteps"] === true}
                      onChange={(e) => set({ [r.key]: e.target.checked })}
                      slotProps={{ input: { "aria-label": r.label } }}
                    />
                  )
                }
              />
            ))}
          </Stack>
        </Paper>
      )}
    </Stack>
  );
}
