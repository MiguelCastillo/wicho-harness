import { Box, LinearProgress, Typography } from "@mui/material";

// The bar shown while a model loads: a thin bar plus "Loading 42%", or "Loading…" with an
// indeterminate bar when the server sent no percent (older llama.cpp builds).
export function LoadingBar({ id, percent }: { id: string; percent: number | null }) {
  const text = percent == null ? "Loading…" : `Loading ${percent}%`;
  return (
    <Box
      role="progressbar"
      aria-label={percent == null ? `Loading ${id}` : `Loading ${id}: ${percent}%`}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuenow={percent ?? undefined}
      sx={{ width: "100%", minWidth: "6rem", display: "flex", flexDirection: "column", gap: 0.25 }}
    >
      <LinearProgress
        aria-hidden
        variant={percent == null ? "indeterminate" : "determinate"}
        value={percent ?? 0}
        sx={{ height: "0.25rem", borderRadius: "0.125rem" }}
      />
      <Typography variant="caption" color="text.secondary">
        {text}
      </Typography>
    </Box>
  );
}
