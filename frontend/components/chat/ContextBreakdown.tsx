import { Box, Stack, Typography } from "@mui/material";
import { useEffect, useState } from "react";
import { countContext, type CountedContext } from "../../../shared/api";
import { breakdownRows } from "../../../shared/harness/index";
import type { Buckets } from "../../../shared/types/index";

const COLORS: Record<string, string> = {
  system: "primary.main",
  tools: "secondary.main",
  skills: "success.main",
  conversation: "info.main",
  leftover: "action.disabled",
};

// What the last request was made of: a segmented bar and a row per bucket. The
// page decides nothing. It draws the stored rows (approximate, with the stored
// scale factor if there is one) straight away, asks the server for exact ones
// once each time it opens (it is only mounted while the popover is open), and
// swaps them in if the server answers "counted". "Unavailable" or an error
// keeps the stored rows. An answer for another chat or another stored total is
// ignored. Without a stored breakdown it shows nothing and asks nothing.
export default function ContextBreakdown({
  total,
  buckets,
  scale,
  sessionId,
  count = countContext,
}: {
  total: number;
  buckets?: Buckets;
  scale?: number;
  sessionId?: string;
  count?: (sessionId: string) => Promise<CountedContext>;
}) {
  const key = `${sessionId ?? ""}:${total}`;
  const [counted, setCounted] = useState<{ key: string; buckets: Buckets } | null>(null);
  const has = !!buckets;
  useEffect(() => {
    if (!has || !sessionId) return;
    let current = true;
    count(sessionId)
      .then((a) => {
        if (current && a.source === "counted") {
          setCounted({ key, buckets: { system: a.system, tools: a.tools, skills: a.skills, conversation: a.conversation } });
        }
      })
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [key, has, sessionId, count]);
  if (!buckets) return null;
  const exact = counted && counted.key === key ? counted.buckets : null;
  const rows = breakdownRows(total, exact ?? buckets);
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
        {exact
          ? "Counted by the model server. The last row is what is left over, mostly the model's own reply."
          : `Approximate${scale ? `: estimates scaled x${scale.toFixed(1)}` : ""}. The last row is what is left over, mostly the model's own reply.`}
      </Typography>
    </Box>
  );
}
