import { Box, Stack, Typography } from "@mui/material";
import { breakdownRows, type Buckets } from "./contextBuckets";

const COLORS: Record<string, string> = {
  system: "primary.main",
  tools: "secondary.main",
  skills: "success.main",
  conversation: "info.main",
  leftover: "action.disabled",
};

// What the last request was made of: a segmented bar and a row per bucket. It
// draws the stored numbers (breakdownRows) and decides nothing; without a
// stored breakdown the popover shows only the total.
export default function ContextBreakdown({ total, buckets }: { total: number; buckets?: Buckets }) {
  if (!buckets) return null;
  const rows = breakdownRows(total, buckets);
  return (
    <Box data-testid="context-breakdown">
      <Box sx={{ display: "flex", height: "0.5rem", borderRadius: 1, overflow: "hidden", mb: 1, border: "1px solid", borderColor: "divider" }}>
        {rows.map((r) => (
          <Box key={r.key} data-segment={r.key} sx={{ width: `${r.percent}%`, bgcolor: COLORS[r.key] }} />
        ))}
      </Box>
      <Stack spacing={0.25}>
        {rows.map((r) => (
          <Stack key={r.key} direction="row" data-row={r.key} sx={{ alignItems: "center", gap: 1 }}>
            <Box sx={{ width: "0.5rem", height: "0.5rem", borderRadius: "50%", bgcolor: COLORS[r.key], flexShrink: 0 }} />
            <Typography variant="caption" color="text.secondary" sx={{ flexGrow: 1 }}>
              {r.label}
            </Typography>
            <Typography variant="caption" color="text.secondary">
              {r.tokens.toLocaleString()}
            </Typography>
          </Stack>
        ))}
      </Stack>
      <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 0.5 }}>
        Counts are estimates; the last row is what the model server counted beyond them.
      </Typography>
    </Box>
  );
}
