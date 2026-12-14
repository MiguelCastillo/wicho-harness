import { useEffect, useState } from "react";
import { Typography } from "@mui/material";
import { getUpdateCheck } from "../../../shared/api";
import { asAppVersion, appVersion } from "../../lib/appVersion";

// The modest version line at the bottom of every settings page. It answers
// the per-device question — which build is THIS device running? — with the
// server's own words and the page's own stamp, never a guess:
//   page   the version stamped into the bundle this browser loaded
//          (appVersion(), frontend/lib/appVersion.ts),
//   server the running server's own version (GET /api/update-check,
//          backend/platform/serverVersion.ts), asked once when the page opens.
// Two devices on the same server can still run different pages, so both are
// named; when they differ, the page is older than the server's build.
// Unknown is drawn as "unknown", never invented and never hidden: a build
// with no stamp, a server that answers none, and a check that fails all read
// the same way. Until the check answers, nothing is drawn (start with
// nothing, as the plan cards do). The labels never decide staleness — the
// bundle's file-name comparison does that alone (state/bundleStale.ts).

export default function VersionFooter() {
  // undefined: the check has not answered yet; null: the server named no
  // version (or the check failed).
  const [server, setServer] = useState<string | null | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    getUpdateCheck()
      .then((answer) => {
        if (alive) setServer(asAppVersion(answer?.serverVersion));
      })
      .catch(() => {
        if (alive) setServer(null);
      });
    return () => {
      alive = false;
    };
  }, []);
  if (server === undefined) return null;
  return (
    <Typography variant="caption" color="text.secondary" sx={{ display: "block", mt: 4 }}>
      Version — this page {appVersion() ?? "unknown"} · server {server ?? "unknown"}
    </Typography>
  );
}