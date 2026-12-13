import { Alert, Button } from "@mui/material";
import type { ChatError } from "../../state/chatErrors";
import { NoticeAlert } from "../shared/NoticeAlert";

// The red banner under the chat for one error entry. What it draws follows the
// entry's kind, which was decided where the error was made (never from its
// text):
// - an error copied from the server's run is drawn as a plain message: the
//   server owns it and it goes when the run's error does;
// - a transient error has a Try again button, which reruns that entry's
//   recheck (`onTryAgain`); the owner removes the entry when the recheck
//   passes, so the banner never decides things are fine itself;
// - a dismissible error has a Dismiss button, which closes just this entry.
// A transient entry the owner can't recheck (`onTryAgain` missing: no check
// named, or one this page doesn't know) gets Dismiss instead, so no banner is
// left with nothing to press.
// The buttons go in the banner's actions row, never the Alert action slot.
export type ErrorBannerProps = {
  error: ChatError;
  fromRun?: boolean;
  onTryAgain?: () => void;
  onDismiss: () => void;
};

export default function ErrorBanner({ error, fromRun = false, onTryAgain, onDismiss }: ErrorBannerProps) {
  if (fromRun) return <Alert severity="error">{error.message}</Alert>;
  const retry = error.kind === "transient" && onTryAgain !== undefined;
  return (
    <NoticeAlert
      severity="error"
      actions={
        retry ? (
          <Button size="small" onClick={onTryAgain}>
            Try again
          </Button>
        ) : (
          <Button size="small" onClick={onDismiss}>
            Dismiss
          </Button>
        )
      }
    >
      {error.message}
    </NoticeAlert>
  );
}
