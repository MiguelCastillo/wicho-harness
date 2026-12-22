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
import StarIcon from "@mui/icons-material/Star";
import DefaultButton from "../shared/DefaultButton";
import { type ModelSettings, listModels } from "../../../shared/api";
import type { Connector, Model } from "../../../shared/types/index";
import ExperimentalSection from "../settings/ExperimentalSection";
import ModelKnobs, { type KnobChanges } from "./ModelKnobs";
import ModelHeader from "./ModelHeader";
import ModelRowControls, { MODEL_CARD_SX } from "./ModelRowControls";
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
  changeSetting: (id: string, changes: KnobChanges) => void;
  changeDefault: (id: string) => void;
}) {
  const [models, setModels] = useState<Model[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    listModels(connector.id, connector.kind)
      .then(setModels)
      .catch((e) => setError(e.message));
  }, [connector.id]);

  // The connection's starred (default) model, when the list has it: the
  // quick-access section above the list shows it as its own card, drawn with
  // the same row the list draws (modelRow), so its Effort picker is one tap
  // away. Nothing new is asked of the server; the list and the settings above
  // feed it. Not drawn while the list loads (models is null then), when
  // nothing is starred, or when the starred id is not in the list. The same
  // rule the server models page follows: the section is about the star, not
  // about the connection's kind.
  const starred = models && connector.defaultModel ? (models.find((m) => m.id === connector.defaultModel) ?? null) : null;

  // One model's row as drawn on Settings → Models: the name with its details,
  // the Effort knob and the star. The list and the starred section both draw
  // their rows with this, so the two can't drift apart. (There is no load or
  // delete here: Anthropic runs the models.)
  const modelRow = (m: Model, { divider, key }: { divider: boolean; key: string }) => (
    // A small card on a phone (details, then star and Effort); one row on a wider screen.
    <ListItem key={key} divider={divider} sx={MODEL_CARD_SX}>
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
      {/* Effort, when this model takes it (its own capabilities say),
          then the star at the end. */}
      <ModelRowControls
        knobs={<ModelKnobs kind="anthropic" id={m.id} capabilities={m.capabilities} settings={settingsFor(m.id)} change={changeSetting} />}
        buttons={<DefaultButton id={m.id} current={connector.defaultModel} change={changeDefault} />}
      />
    </ListItem>
  );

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
        <Stack spacing={2}>
          {/* Quick access to the connection's starred (default) model: the
              same row the list draws, in its own card under a small label —
              the same card the server models page puts on top. */}
          {starred && (
            <Paper variant="outlined">
              <Stack direction="row" spacing={0.5} sx={{ alignItems: "center", px: { xs: 2.5, sm: 3 }, pt: 2 }}>
                <StarIcon fontSize="small" color="primary" />
                <Typography variant="body2" color="text.secondary">
                  Starred model
                </Typography>
              </Stack>
              <List disablePadding>{modelRow(starred, { divider: false, key: starred.id })}</List>
            </Paper>
          )}

          {/* Model list */}
          <Paper variant="outlined">
            <List disablePadding>
              {models.map((m, i) => modelRow(m, { divider: i < models.length - 1, key: m.id }))}
            </List>
          </Paper>
        </Stack>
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
