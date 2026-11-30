import { Box, Paper, Switch, TextField, Typography } from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import type { ValidationKind } from "../../../shared/api";

// The id the server uses for "no check" (backend/sessions/validationKinds.ts).
export const VALIDATION_OFF = "off";
export const VALIDATION_LABEL = "Check chat answers";

// Settings → Agent, "Validation loop": how the agent checks its own chat replies.
// The kinds come from the server as they are; this only draws them. While the
// list has one kind besides "off", it is a switch between the two; with more,
// a picker of every kind. With no kind besides "off" nothing is drawn.
export default function AgentValidation({
  kinds,
  chosen,
  onChoose,
}: {
  kinds: ValidationKind[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const off = kinds.find((k) => k.id === VALIDATION_OFF);
  const others = kinds.filter((k) => k.id !== VALIDATION_OFF);
  if (others.length === 0) return null;
  const single = off && others.length === 1 ? others[0] : undefined;
  const current = kinds.find((k) => k.id === chosen);

  return (
    <Box data-testid="agent-validation">
      <Typography variant="h6">Validation loop</Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        How the agent checks its own chat replies and corrects them before you see them. A dynamic check asks a model to
        review the reply.
      </Typography>
      <Paper variant="outlined">
        {single ? (
          <SettingsOption
            label={VALIDATION_LABEL}
            description={single.description}
            control={
              <Switch
                edge="end"
                checked={chosen === single.id}
                onChange={(e) => onChoose(e.target.checked ? single.id : VALIDATION_OFF)}
                slotProps={{ input: { "aria-label": VALIDATION_LABEL } }}
              />
            }
          />
        ) : (
          <SettingsOption
            label={VALIDATION_LABEL}
            description={current?.description}
            control={
              <TextField
                select
                size="small"
                sx={{ minWidth: "10rem" }}
                value={current ? current.id : ""}
                onChange={(e) => onChoose(e.target.value)}
                slotProps={{ select: { native: true }, htmlInput: { "aria-label": VALIDATION_LABEL } }}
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
