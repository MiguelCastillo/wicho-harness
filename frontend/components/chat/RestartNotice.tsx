import { useEffect, useState } from "react";
import { subscribeRestart } from "../../state/restartNotice";
import { NoticeAlert } from "../shared/NoticeAlert";

// The banner shown while the server's `restart` event says a restart was asked
// for and this server has not gone down yet (see
// frontend/state/restartNotice.ts). The page only draws what the server's
// event says: nothing at all before an event has been heard, and nothing for
// "idle" — the new server's snapshot says idle, which clears the banner.
// There are no buttons: nothing here is for the user to decide, and the server
// re-tells the state whenever it changes.
export default function RestartNotice() {
  const [pending, setPending] = useState(false);
  useEffect(() => subscribeRestart((notice) => setPending(notice?.state === "pending")), []);
  if (!pending) return null;
  return <NoticeAlert severity="info">The server is restarting. Running replies finish and are saved before it goes down.</NoticeAlert>;
}