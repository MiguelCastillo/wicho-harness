import type { ReactNode } from "react";
import { Alert, Stack, type AlertProps } from "@mui/material";

// A banner message. Buttons for a banner always go in `actions`, which draws
// them in a row under the message. Never use the Alert `action` slot: it puts
// the buttons beside the text and squeezes the message on narrow screens.
export type NoticeAlertProps = Omit<AlertProps, "action"> & { actions?: ReactNode };

export function NoticeAlert({ actions, children, sx, ...rest }: NoticeAlertProps) {
  return (
    <Alert
      {...rest}
      sx={[
        { "& .MuiAlert-message": { minWidth: 0, flexGrow: 1 } },
        ...(Array.isArray(sx) ? sx : sx ? [sx] : []),
      ]}
    >
      {children}
      {actions ? (
        <Stack direction="row" spacing={1} sx={{ mt: 1.5 }}>
          {actions}
        </Stack>
      ) : null}
    </Alert>
  );
}
