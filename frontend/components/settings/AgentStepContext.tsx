import { Box, FormControlLabel, Paper, Radio, RadioGroup, Typography } from "@mui/material";
import type { StepContextKind } from "../../../shared/api";
import type { StepContext } from "../../../shared/types";

export const STEP_CONTEXT_TITLE = "Plan step context";

// Settings → Agent, next to "Plan step replies": how a plan step keeps its
// requests under the model's window. The step context kinds come from the
// server as they are (backend/sessions/stepContextKinds.ts); this only draws
// them, one choice per kind with its label and description, the saved one
// selected. The server reads the value once when a run starts, so a change
// applies from the next plan run. With no kinds nothing is drawn.
export default function AgentStepContext({
  kinds,
  chosen,
  onChoose,
}: {
  kinds: StepContextKind[];
  chosen: StepContext;
  onChoose: (id: StepContext) => void;
}) {
  if (kinds.length === 0) return null;
  // A saved value the list doesn't have selects nothing rather than a guess.
  const value = kinds.some((k) => k.id === chosen) ? chosen : "";

  return (
    <Box data-testid="agent-step-context">
      <Typography variant="h6" id="agent-step-context-title">
        {STEP_CONTEXT_TITLE}
      </Typography>
      <Typography color="text.secondary" sx={{ mb: 1.5 }}>
        How a plan step keeps its requests within the model's window as the step grows. Applies from the next plan run;
        a plan that is running keeps its choice.
      </Typography>
      <Paper variant="outlined" sx={{ px: 2, py: 1 }}>
        <RadioGroup
          aria-labelledby="agent-step-context-title"
          value={value}
          onChange={(e) => {
            const kind = kinds.find((k) => k.id === e.target.value);
            if (kind) onChoose(kind.id);
          }}
        >
          {kinds.map((k) => (
            <FormControlLabel
              key={k.id}
              value={k.id}
              control={<Radio />}
              sx={{ py: 0.5 }}
              label={
                <>
                  <Typography>{k.label}</Typography>
                  <Typography variant="body2" color="text.secondary">
                    {k.description}
                  </Typography>
                </>
              }
            />
          ))}
        </RadioGroup>
      </Paper>
    </Box>
  );
}
