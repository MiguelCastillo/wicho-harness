import type { ReactNode } from "react";
import { Box, Stack } from "@mui/material";

// The spacing of a model card (each row's ListItem) on Settings → Models, for
// every connection kind: room around and inside the card so it doesn't feel
// cramped; a small card on a phone, one row on a wider screen.
export const MODEL_CARD_SX = {
  py: { xs: 3, sm: 2.5 },
  px: { xs: 2.5, sm: 3 },
  gap: { xs: 2.5, sm: 3 },
  flexDirection: { xs: "column", sm: "row" },
  alignItems: { xs: "stretch", sm: "center" },
} as const;

// The controls line of a model row (Settings → Models), for every connection
// kind: the model's knobs (its dropdown) first, filling the line, and the
// row's buttons (star, and for a local server delete and Load / Unload) at
// the right end. A model with no knob leaves the space empty, so the buttons
// stay put. Drawn here once so Claude's rows and a local server's rows can't
// drift apart.
export default function ModelRowControls({ knobs, buttons }: { knobs: ReactNode; buttons: ReactNode }) {
  return (
    <Stack direction="row" sx={{ flexShrink: 0, alignItems: "center", gap: 1 }}>
      <Box sx={{ flex: 1, minWidth: "8rem", "& .MuiTextField-root": { width: "100%" } }}>{knobs}</Box>
      {buttons}
    </Stack>
  );
}
