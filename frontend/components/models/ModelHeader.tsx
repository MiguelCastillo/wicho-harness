import type { ReactNode } from "react";
import { Box, Stack } from "@mui/material";
import type { Capabilities } from "../../../shared/types/index";
import ModelBadgeIcons from "./ModelBadgeIcons";

// The first row of a model's card on the Models pages: the name (and whatever
// goes with it) on the left, then anything extra (like the expand chevron),
// then the capability icons pinned to the right end. The icons never move
// down a line, so every card has them in the same place; a long name wraps
// on the left instead.
export default function ModelHeader({
  children,
  capabilities,
  end,
}: {
  children: ReactNode;
  capabilities?: Capabilities;
  /** Drawn at the right end, just before the capability icons (same line as them). */
  end?: ReactNode;
}) {
  return (
    <Stack direction="row" spacing={1} sx={{ alignItems: "flex-start", justifyContent: "space-between" }}>
      <Box sx={{ flex: 1, minWidth: 0 }}>{children}</Box>
      {/* Same height as a line of the name, so the icons sit level with its first line. */}
      <Box sx={{ flexShrink: 0, height: "1.5rem", display: "flex", alignItems: "center", gap: 1, whiteSpace: "nowrap" }}>
        {end}
        <ModelBadgeIcons capabilities={capabilities} />
      </Box>
    </Stack>
  );
}