import { useState } from "react";
import { Alert, Box, CircularProgress, List, ListItem, ListItemText, Paper, Stack, Switch, Typography } from "@mui/material";
import { preferenceRowsFor } from "./connections";
import { usePreferences } from "./usePreferences";
import { useConnectorKinds } from "./useConnectorKinds";

// Options for llama.cpp servers. The rows come from the llama connector
// (src/connections/llama.ts); this page only draws the rows of the connector
// kinds the user has, so a later llama option needs no change here.
export default function LlamaSection() {
  const [error, setError] = useState<string | null>(null);
  const [prefs, set] = usePreferences(setError);
  const kinds = useConnectorKinds();
  const rows = preferenceRowsFor(kinds ?? []);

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
          <List disablePadding>
            {rows.map((r, i) => (
              <ListItem
                key={r.key}
                divider={i < rows.length - 1}
                // Room for the switch, which is wider than ListItem leaves by default.
                sx={{ pr: 10 }}
                secondaryAction={
                  <Switch
                    edge="end"
                    checked={prefs[r.key] === true}
                    onChange={(e) => set({ [r.key]: e.target.checked })}
                    slotProps={{ input: { "aria-label": r.label } }}
                  />
                }
              >
                <ListItemText primary={r.label} secondary={r.description} />
              </ListItem>
            ))}
          </List>
        </Paper>
      )}
    </Stack>
  );
}
