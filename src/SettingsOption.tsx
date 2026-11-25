import type { ReactNode } from "react";
import { Box, Stack, Typography } from "@mui/material";

// One settings option, as a row: the option's name on the top line with its
// control (a switch, a picker, ...) at the right end of that line, and the
// description below on its own, full width. The control is passed in, so the
// same row serves switches and pickers alike.
export default function SettingsOption({
  label,
  description,
  control,
  divider,
}: {
  label: ReactNode;
  description?: ReactNode;
  control: ReactNode;
  divider?: boolean;
}) {
  return (
    <Box sx={{ px: 2, py: 1.5, borderBottom: divider ? 1 : 0, borderColor: "divider" }}>
      <Stack direction="row" spacing={2} sx={{ alignItems: "center", justifyContent: "space-between" }}>
        <Typography sx={{ flex: 1, minWidth: 0, lineHeight: 1.4 }}>{label}</Typography>
        <Box sx={{ flexShrink: 0 }}>{control}</Box>
      </Stack>
      {description && (
        <Typography variant="body2" color="text.secondary" sx={{ mt: 0.5, lineHeight: 1.5 }}>
          {description}
        </Typography>
      )}
    </Box>
  );
}
