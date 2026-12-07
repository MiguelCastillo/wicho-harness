import { useEffect, useState } from "react";
import {
  Alert,
  Box,
  CircularProgress,
  List,
  ListItem,
  ListItemText,
  Paper,
  Stack,
  Typography,
} from "@mui/material";
import DefaultButton from "../shared/DefaultButton";
import { type ModelSettings, listModels } from "../../../shared/api";
import type { Connector, Effort, Model } from "../../../shared/types/index";
import ExperimentalSection from "../settings/ExperimentalSection";
import ModelKnobs from "./ModelKnobs";
import ModelHeader from "./ModelHeader";
import { lifecycleNote } from "../../models/modelBadges";

// Anthropic's API: the Claude models the key can use, to pick from in chat.
// There's nothing to download, load or delete; Effort is the one option.
export default function AnthropicModels({
  connector,
  settingsFor,
  changeSetting,
  changeDefault,
}: {
  connector: Connector;
  settingsFor: (id: string) => ModelSettings;
  changeSetting: (id: string, changes: { think?: boolean; effort?: Effort | undefined }) => void;
  changeDefault: (id: string) => void;
}) {
  const [models, setModels] = useState<Model[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listModels(connector.id)
      .then(setModels)
      .catch((e) => setError(e.message));
  }, [connector.id]);

  return (
    <Stack spacing={2}>
      <Box>
        <Typography variant="h5">Models</Typography>
        <Typography color="text.secondary">
          The Claude models {connector.name} offers your key. Pick one in chat; Anthropic runs them, so there's nothing
          to download or load.
        </Typography>
      </Box>
      {error && <Alert severity="error">{error}</Alert>}
      {!models ? (
        !error && <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        <Paper variant="outlined">
          <List disablePadding>
            {models.map((m, i) => (
              // A small card on a phone (details, then star and Effort); one row on a wider screen.
              <ListItem
                key={m.id}
                divider={i < models.length - 1}
                sx={{
                  gap: { xs: 1, sm: 2 },
                  flexDirection: { xs: "column", sm: "row" },
                  alignItems: { xs: "stretch", sm: "center" },
                }}
              >
                <ListItemText
                  sx={{ minWidth: 0, m: 0 }}
                  slotProps={{ primary: { sx: { overflowWrap: "anywhere" } }, secondary: { sx: { overflowWrap: "anywhere" } } }}
                  primary={<ModelHeader capabilities={m.capabilities}>{m.name ?? m.id}</ModelHeader>}
                  secondary={
                    <>
                      <Typography component="span" variant="body2" sx={{ fontFamily: "monospace" }}>
                        {m.id}
                      </Typography>
                      {m.contextSize ? ` · ${m.contextSize.toLocaleString()}-token context` : ""}
                      {lifecycleNote(m.capabilities) && (
                        <Typography component="span" variant="body2" color="warning.main" sx={{ display: "block", mt: 0.5 }}>
                          {lifecycleNote(m.capabilities)}
                        </Typography>
                      )}
                    </>
                  }
                />
                <Stack
                  direction="row"
                  sx={{ flexShrink: 0, alignItems: "center", gap: 1 }}
                >
                  {/* Effort, when this model takes it (its own capabilities say),
                      fills the line; the star sits at the end. A model with no
                      Effort leaves the space empty so the star stays put. */}
                  <Box sx={{ flex: 1, minWidth: "8rem", "& .MuiTextField-root": { width: "100%" } }}>
                    <ModelKnobs kind="anthropic" id={m.id} capabilities={m.capabilities} settings={settingsFor(m.id)} change={changeSetting} />
                  </Box>
                  <DefaultButton id={m.id} current={connector.defaultModel} change={changeDefault} />
                </Stack>
              </ListItem>
            ))}
          </List>
        </Paper>
      )}

      {/* Explains the Effort picker on each model's row, so it sits right under them. */}
      {models && (
        <Typography variant="body2" color="text.secondary">
          Claude thinks before every answer and between tool calls, as much as it sees fit. <b>Effort</b> sets how
          much: <b>low</b> is quicker and cheaper, <b>high</b>, <b>xhigh</b> and <b>max</b> think longer and more
          carefully. <b>Default</b> sends nothing, so the model's own default applies. Each
          message carries the effort set when it was sent, queued ones included. Models differ in what they take: one
          that takes no effort (Haiku 4.5) has no picker, and the others list only the levels they support. In
          chat, each round of Claude's work has a grey line such as <b>2 steps</b>; click it to open the steps, where a
          bar labelled <b>Reasoning</b> holds what the model thought (for Claude, a summary of it). Click that bar to
          read it; the time it spent thinking shows at the bar's right end. While it thinks, the status line at the
          bottom shows the latest line of its thinking; tap it to read more.
        </Typography>
      )}

      {/* Switches for features still being tried; each is off until turned on. */}
      <ExperimentalSection />
    </Stack>
  );
}
