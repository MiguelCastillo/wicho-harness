import { useEffect, useState } from "react";
import { subscribeUpdate } from "../../state/updateNotice";
import { NoticeAlert } from "../shared/NoticeAlert";

// The banner shown while the server's `update` event says the built client on
// disk is newer than the running server (see frontend/state/updateNotice.ts):
// frontend changes were made, and the server needs a restart to pick them up.
// The page only draws what the server's event says: nothing at all before an
// event has been heard, and nothing for "no update" — a build alone changes
// nothing until the server is restarted, and the new server's snapshot says
// "no update", which clears the banner.
//
// There is no button here: restarting is the restart manager's job (its own
// port on this computer), the page has no way to ask it, and Miguel's design
// keeps the notification itself button-free.
export default function UpdateNotice() {
  const [notice, setNotice] = useState<{ updateAvailable: boolean } | null>(null);
  useEffect(() => subscribeUpdate((n) => setNotice(n ? { updateAvailable: n.updateAvailable } : null)), []);
  if (!notice || !notice.updateAvailable) return null;
  return (
    <NoticeAlert severity="info">
      The page was rebuilt while the server was running. Restart the server to pick up the frontend changes; nothing else is
      affected until then.
    </NoticeAlert>
  );
}