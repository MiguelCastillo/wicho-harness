import { Box, Paper, Switch, TextField, Typography } from "@mui/material";
import SettingsOption from "../shared/SettingsOption";
import type { VerificationKind } from "../../../shared/api";

// The id the server uses for "no verification" (backend/sessions/verificationKinds.ts).
export const VERIFICATION_OFF = "off";
export const VERIFICATION_LABEL = "Verify chat answers";

// Settings → Agent, "Verification loop": how the agent verifies its own chat replies.
// The verification kinds come from the server as they are; this only draws them. While the
// list has one kind besides "off", it is a switch between the two; with more,
// a picker of every kind. With no kind besides "off" nothing is drawn.
export default function AgentVerification({
  kinds,
  chosen,
  onChoose,
}: {
  kinds: VerificationKind[];
  chosen: string;
  onChoose: (id: string) => void;
}) {
  const off = kinds.find((k) => k.id === VERIFICATION_OFF);
  const others = kinds.filter((k) => k.id !== VERIFICATION_OFF);
  if (others.length === 0) return null;
  const single = off && others.length === 1 ? others[0] : undefined;
  const current = kinds.find((k) => k.id === chosen);

  return (
    <Box data-testid="agent-verification">
      <Typography variant="h6">Verification loop</Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        How the agent verifies its own chat replies and corrects them before you see them. A dynamic verification asks a
        model to review the reply.
      </Typography>
      <Paper variant="outlined">
        {single ? (
          <SettingsOption
            label={VERIFICATION_LABEL}
            description={single.description}
            control={
              <Switch
                edge="end"
                checked={chosen === single.id}
                onChange={(e) => onChoose(e.target.checked ? single.id : VERIFICATION_OFF)}
                slotProps={{ input: { "aria-label": VERIFICATION_LABEL } }}
              />
            }
          />
        ) : (
          <SettingsOption
            label={VERIFICATION_LABEL}
            description={current?.description}
            control={
              <TextField
                select
                size="small"
                sx={{ minWidth: "10rem" }}
                value={current ? current.id : ""}
                onChange={(e) => onChoose(e.target.value)}
                slotProps={{ select: { native: true }, htmlInput: { "aria-label": VERIFICATION_LABEL } }}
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
