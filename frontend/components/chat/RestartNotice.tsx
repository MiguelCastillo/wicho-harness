import { useEffect, useState } from "react";
import { subscribeRestart, subscribeRestartDone } from "../../state/restartNotice";
import { NoticeAlert } from "../shared/NoticeAlert";

// The banner shown while the server's `restart` event says a restart was asked
// for and this server has not gone down yet (see
// frontend/state/restartNotice.ts). The page only draws what the server's
// event says: nothing at all before an event has been heard, and nothing for
// "idle" — the new server's snapshot says idle, which clears the banner.
// When the new server's event says the restart is done (its `kind: "done"`),
// the banner says so once and then clears; the page never works that out
// itself. There are no buttons: nothing here is for the user to decide, and
// the server re-tells the state whenever it changes.
export default function RestartNotice() {
  const [notice, setNotice] = useState<{ state: string; open: number } | null>(null);
  const [done, setDone] = useState(false);
  useEffect(() => {
    const offRestart = subscribeRestart((n) => {
      setNotice(n ? { state: n.state, open: n.open } : null);
      // A new pending event after a done means another restart: the done
      // word is over.
      if (n?.state === "pending") setDone(false);
    });
    const offDone = subscribeRestartDone(() => setDone(true));
    return () => {
      offRestart();
      offDone();
    };
  }, []);
  if (done && (!notice || notice.state !== "pending")) {
    // The new server said the restart is done: a plain line, no buttons.
    return (
      <NoticeAlert severity="success">The server restarted. Everything was saved before it went down.</NoticeAlert>
    );
  }
  if (!notice || notice.state !== "pending") return null;
  // The count is the server's own, from the event; it is 0 once the last
  // in-flight reply closed (the drain's wait ended), and then the server is
  // on its way down. The page never counts anything itself.
  const waiting =
    notice.open > 0
      ? `Waiting for ${notice.open} in-flight ${notice.open === 1 ? "reply" : "replies"} to finish. Nothing is cut.`
      : "Nothing is in flight; the server is saving and going down.";
  return (
    <NoticeAlert severity="info">
      The server is restarting. {waiting} Messages sent meanwhile wait in the chat's queue, and everything is saved before it goes down.
    </NoticeAlert>
  );
}