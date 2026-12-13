import { useEffect, useState } from "react";
import { Button } from "@mui/material";
import { subscribeRestart, subscribeRestartDone } from "../../state/restartNotice";
import { NoticeAlert } from "../shared/NoticeAlert";

// The banner shown while the server's `restart` event says a restart was asked
// for and this server has not gone down yet (see
// frontend/state/restartNotice.ts). The page only draws what the server's
// event says: nothing at all before an event has been heard, and nothing for
// "idle" — the new server's snapshot says idle, which clears the banner.
// The done banner is news only for a page that saw the restart go pending
// (the state module decides that, not the component): a page that merely
// reconnected after a dropped stream is never told "The server restarted."
// The done word clears by itself after 5 seconds; the user can also dismiss
// it with the button in the banner's actions row. The page never
// works the restart state out itself: the banner appears and disappears only
// on the server's events (the timer only takes the done word away).
// While pending, an elapsed-seconds counter ticks once per second. It is a
// difference of two epoch-millisecond timestamps (the server's `askedAt` and
// the page's clock), so no timezone or local-time formatting is involved;
// with no `askedAt` from the server, no counter is drawn — never a guess.
// The banner is pinned: it stays at the top of the chat's scrolling area while
// the chat scrolls, the same way HeldElsewhereLine floats there (same sticky
// pattern, same scroll container in the layout). A restart never scrolls out
// of sight, pending or done.
const PINNED_SX = { position: "sticky", top: 0, zIndex: 1 } as const;
export default function RestartNotice() {
  const [notice, setNotice] = useState<{ state: string; askedAt: number | null } | null>(null);
  const [done, setDone] = useState(false);
  // The done word is temporary: it clears by itself after 5 seconds, and the
  // user can clear it sooner with the button. A new pending means another
  // restart, so the hidden state starts over.
  const [doneHidden, setDoneHidden] = useState(false);
  useEffect(() => {
    const offRestart = subscribeRestart((n) => {
      setNotice(n ? { state: n.state, askedAt: n.askedAt } : null);
      // A new pending event after a done means another restart: the done
      // word is over.
      if (n?.state === "pending") {
        setDone(false);
        setDoneHidden(false);
      }
    });
    const offDone = subscribeRestartDone(() => setDone(true));
    return () => {
      offRestart();
      offDone();
    };
  }, []);
  // The done word clears by itself after 5 seconds. The timer only takes the
  // word away; it never decides the restart is over.
  useEffect(() => {
    if (!done) return;
    const id = setTimeout(() => setDoneHidden(true), 5000);
    return () => clearTimeout(id);
  }, [done]);
  // The elapsed counter: ticks once per second while the banner shows it,
  // and only while the server's event carried an ask time.
  const counting = notice?.state === "pending" && notice.askedAt !== null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!counting) return;
    setNow(Date.now());
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [counting, notice?.askedAt]);

  if (done && !doneHidden && (!notice || notice.state !== "pending")) {
    // The new server said the restart is done: a plain line that clears by
    // itself after 5 seconds, with a button to clear it sooner (the banner's
    // actions row, never the Alert action slot).
    return (
      <NoticeAlert
        severity="success"
        sx={PINNED_SX}
        actions={
          <Button size="small" onClick={() => setDoneHidden(true)}>
            Dismiss
          </Button>
        }
      >
        The server restarted.
      </NoticeAlert>
    );
  }
  if (!notice || notice.state !== "pending") return null;
  // Seconds since the server's ask time, floored; a clock difference only, so
  // a future ask time (clock skew) reads as 0 rather than a negative.
  const elapsed = notice.askedAt === null ? null : Math.max(0, Math.floor((now - notice.askedAt) / 1000));
  return (
    <NoticeAlert severity="info" sx={PINNED_SX}>
      The server is restarting{elapsed === null ? "" : `… ${elapsed}s`}.
    </NoticeAlert>
  );
}