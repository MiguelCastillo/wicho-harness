// PromptCard: a light blue card with a blue bar on the left and an optional small
// label, for text that should stand out from the model's own text (a plan step's
// summary). It scrolls sideways when something inside (a long path) is wider.

import type { ReactNode } from "react";
import { Box, Typography } from "@mui/material";
import { alpha } from "@mui/material/styles";

export function PromptCard({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <Box
      data-testid="prompt-card"
      sx={{
        overflowX: "auto",
        bgcolor: (t) => alpha(t.palette.primary.main, 0.08),
        borderLeft: 4,
        borderColor: "primary.main",
        borderRadius: 0.5,
        px: 1.5,
        py: 1,
      }}
    >
      {label && (
        <Typography
          variant="caption"
          component="div"
          sx={{ color: "primary.main", fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase", mb: 0.5 }}
        >
          {label}
        </Typography>
      )}
      {children}
    </Box>
  );
}
