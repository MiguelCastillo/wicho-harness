import { Box, Paper, Switch, TextField, Typography } from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import type { StepCheckKind } from "../../../shared/api";

// The id the server uses for "no step check" (backend/sessions/stepCheckKinds.ts).
export const STEP_CHECK_OFF = "off";
export const STEP_CHECK_LABEL = "Check model replies to determine if the step is done";

// Settings → Agent, next to "Verification loop": how each plan step is checked
// once its reply ends. The step check kinds come from the server as they are;
// this only draws them. While the list has "off" and one other kind, it is a
// switch between the two, described by the kind's text with what turning it off
// means (the "off" kind's text); with more, a picker of every kind. With no
// kind besides "off" nothing is drawn.
export default function AgentStepCheck({
  kinds,
  chosen,
  onChoose,
}: {
  kinds: StepCheckKind[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const off = kinds.find((k) => k.id === STEP_CHECK_OFF);
  const others = kinds.filter((k) => k.id !== STEP_CHECK_OFF);
  if (others.length === 0) return null;
  const single = off && others.length === 1 ? others[0] : undefined;
  const current = kinds.find((k) => k.id === chosen);

  return (
    <Box data-testid="agent-step-check">
      <Typography variant="h6">Plan step replies</Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        How the agent decides from the model's replies whether a plan step is done.
      </Typography>
      <Paper variant="outlined">
        {single && off ? (
          <SettingsOption
            label={STEP_CHECK_LABEL}
            description={`${single.description} Turned off: ${off.description}`}
            control={
              <Switch
                edge="end"
                checked={chosen === single.id}
                onChange={(e) => onChoose(e.target.checked ? single.id : STEP_CHECK_OFF)}
                slotProps={{ input: { "aria-label": STEP_CHECK_LABEL } }}
              />
            }
          />
        ) : (
          <SettingsOption
            label={STEP_CHECK_LABEL}
            description={current?.description}
            control={
              <TextField
                select
                size="small"
                sx={{ minWidth: "10rem" }}
                value={current ? current.id : ""}
                onChange={(e) => onChoose(e.target.value)}
                slotProps={{ select: { native: true }, htmlInput: { "aria-label": STEP_CHECK_LABEL } }}
              >
                {!current && <option value="" />}
                {kinds.map((k) => (
                  <option key={k.id} value={k.id}>
                    {k.label}
                  </option>
                ))}
              </TextField>
            }
          />
        )}
      </Paper>
    </Box>
  );
}
