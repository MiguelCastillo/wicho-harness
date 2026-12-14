import { useEffect, useState } from "react";
import { Button } from "@mui/material";
import { subscribeBundleStale } from "../../state/bundleStale";
import { NoticeAlert } from "../shared/NoticeAlert";

// The banner shown when the server's update-check says its built bundle is a
// different one than the bundle this page loaded (see
// frontend/state/bundleStale.ts). The page only draws what the server's
// answer says: unknown on either side — a dev server, no build, a server
// that cannot be reached — means no banner at all, never a guess. When the
// answer names the arriving build's version, the banner says which one is
// arriving; when that version is unknown (no stamp, a mis-shaped label), the
// banner falls back to the wording without a number. The version is only a
// name: it never decides staleness (the bundle comparison does that, on the
// server's answer alone). The banner never clears by itself and carries no
// timer or elapsed counter: a page can only become fresh by loading the new
// bundle, which means reloading, so the only way out is the Reload button (a
// plain location.reload()). Like RestartNotice it is pinned: it stays at the
// top of the chat's scrolling area while the chat scrolls (same sticky
// pattern, same scroll container in the layout), so the word about the new
// version is never scrolled out of sight.
const PINNED_SX = { position: "sticky", top: 0, zIndex: 1 } as const;
export default function BundleNotice() {
  const [stale, setStale] = useState(false);
  const [arriving, setArriving] = useState<string | null>(null);
  useEffect(() => subscribeBundleStale((s, version) => {
    setStale(s);
    setArriving(version);
  }), []);
  if (!stale) return null;
  return (
    <NoticeAlert
      severity="info"
      sx={PINNED_SX}
      actions={
        <Button size="small" variant="outlined" onClick={() => location.reload()}>
          Reload
        </Button>
      }
    >
      {arriving
        ? `A new version (${arriving}) is available. Reload to use it.`
        : "A new version of the page is available. Reload to use it."}
    </NoticeAlert>
  );
}