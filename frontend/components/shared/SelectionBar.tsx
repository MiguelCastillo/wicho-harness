import { type ReactNode } from "react";
import { Box, Button, Paper, useMediaQuery } from "@mui/material";
import { CardMainLine } from "./TextRoles";

// The select-then-act action bar (email-client style): it says how many are
// picked and carries the actions to take on the picks plus a Clear to put the
// picking down. The page draws nothing else about the selection; the actions
// are the page's own buttons, passed in as children, so every page's bar looks
// the same and each page owns what its actions do.
//
// On phones it pins to the bottom of the viewport, where a thumb reaches.
// When the page passes `persistent` the bar stays up with nothing picked, at
// both widths, so picking never shifts the list; `leading` is a control the
// page keeps at the bar's left end (the wire list's Select all).
//
// Spacing and sizes are theme spacing and the count uses a text role, per the
// styling rules.

export default function SelectionBar({
  count,
  busy,
  onClear,
  clearLabel = "Clear",
  leading,
  persistent = false,
  children,
}: {
  count: number;
  // One action is in flight: the buttons wait for it, so two never run at once.
  busy?: boolean;
  onClear: () => void;
  clearLabel?: string;
  // A control at the bar's left end, drawn before the count.
  leading?: ReactNode;
  // Draw the bar even with nothing picked, so the leading control and the
  // space stay put while picking.
  persistent?: boolean;
  children?: ReactNode;
}) {
  const narrow = useMediaQuery((t) => t.breakpoints.down("sm"));
  if (count === 0 && !persistent) return null;
  return (
    <Paper
      variant="outlined"
      data-selection-bar
      sx={{
        display: "flex",
        alignItems: "center",
        gap: 0.5,
        flexWrap: "wrap",
        p: 1,
        bgcolor: "background.paper",
        // Pinned on phones: full width at the bottom, above the page's own
        // content (the app's dialogs sit higher in the theme's z order).
        ...(narrow
          ? { position: "fixed", bottom: 0, left: 0, right: 0, px: 2, zIndex: (t) => t.zIndex.appBar, boxShadow: 8 }
          : {}),
      }}
    >
      {leading}
      {count > 0 && (
        <CardMainLine>
          {count} selected
        </CardMainLine>
      )}
      <Box sx={{ flexGrow: 1 }} />
      {children}
      <Button size="small" disabled={busy || count === 0} onClick={onClear} data-selection-clear>
        {clearLabel}
      </Button>
    </Paper>
  );
}