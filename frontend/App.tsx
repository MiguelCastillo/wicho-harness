import { useEffect, useState } from "react";
import { Box, CircularProgress } from "@mui/material";
import Chat from "./components/chat/Chat";
import Settings from "./components/settings/Settings";
import Welcome from "./components/chat/Welcome";
import { ApiError, getConnectors } from "../shared/api";
import Pair from "./components/settings/Pair";
import UnpairedPairing from "./components/settings/UnpairedPairing";
import WireViewer from "./components/wire/WireViewer";
import TrajectoryViewer from "./components/trajectory/TrajectoryViewer";
import { WELCOME_HASH, hasWelcomeMarker, settingsHash, welcomeHidden, welcomeRedirect } from "./state/welcomeState";
import { openChatHash, routeSession } from "../shared/state/sessionRoute";

// Hash routes: "" and "#/session/<id>" are chat, "#/settings/<section>" is
// settings. Hash routing needs no server support and survives reloads. Chat
// itself follows session addresses after load (back and forward), so it is
// never remounted for them.
function useHash() {
  // Before anything reads the address, so a page opened on a session address
  // has Chat's first load find the chat it names.
  const [hash, setHash] = useState(() => {
    routeSession(location.hash, localStorage);
    return location.hash;
  });
  useEffect(() => {
    const onChange = () => setHash(location.hash);
    addEventListener("hashchange", onChange);
    return () => removeEventListener("hashchange", onChange);
  }, []);
  return hash;
}

export default function App() {
  const hash = useHash();
  const settings = hash.match(/^#\/settings(?:\/([\w-]+))?/);
  // "?from=welcome" on the address: the user came from the getting-started checklist.
  const welcome = hasWelcomeMarker(hash);

  const onWelcome = /^#\/welcome/.test(hash);
  // "#/pair/<code>": a phone that scanned the QR code in Settings → Phone.
  const pairing = hash.match(/^#\/pair\/([\w-]+)/);
  // "#/wire" and "#/wire/<chat>/<id>": the wire recordings viewer.
  const onWire = /^#\/wire(\/|$)/.test(hash);
  // "#/trajectory" and "#/trajectory/<chat id>": the trajectory view.
  const onTrajectory = /^#\/trajectory(\/|$)/.test(hash);

  // On load, a first-time user (no connectors, checklist not exited) goes to
  // the checklist; nothing shows until that's known. A page opened straight
  // on Settings is left alone, and later navigation never redirects.
  const [booted, setBooted] = useState(false);
  // The server turned this device away: it isn't this computer and isn't paired.
  const [unpaired, setUnpaired] = useState(false);
  useEffect(() => {
    getConnectors()
      .then((l) => welcomeRedirect({ connectorCount: l.connectors.length, hidden: welcomeHidden() }))
      .catch((e) => {
        if (e instanceof ApiError && e.status === 401) setUnpaired(true);
        return "stay" as const;
      })
      .then((d) => {
        if (d === "redirect" && !/^#\/(settings|welcome|wire|trajectory)/.test(location.hash)) location.replace(WELCOME_HASH);
        setBooted(true);
      });
  }, []);
  if (pairing) return <Pair token={pairing[1]} />;
  if (unpaired) return <UnpairedPairing />;
  // The wire recordings viewer is a page of its own, opened in its own tab
  // from Settings → Dev: no chat is mounted under it. The trajectory view is
  // the same kind of dev-only page.
  if (onWire) return <WireViewer hash={hash} />;
  if (onTrajectory) return <TrajectoryViewer hash={hash} />;
  if (!booted) return <CircularProgress sx={{ display: "block", mx: "auto", mt: 12 }} />;

  return (
    <>
      {/* Chat stays mounted under Settings so an open conversation survives a visit there.
          Because it is still alive while hidden, anything it does to the whole window
          (scrolling, listening to the keyboard) must check that it is shown: see the
          `active` flag on ChatLayout. We tried the other way, a real page load into
          and out of Settings so only one page exists at a time. It does stop the
          chat touching Settings, but it is a harsh experience: the page flashes and
          reloads, an unsent draft is lost and the chat's scroll position is gone.
          Don't switch to full page loads for this; guard the hidden chat instead. */}
      <Box sx={{ display: settings || onWelcome ? "none" : "block" }}>
        <Chat visible={!settings && !onWelcome} onOpenSettings={() => (location.hash = settingsHash("connectors"))} />
      </Box>
      {onWelcome && <Welcome />}
      {settings && <Settings section={settings[1] ?? "connectors"} welcome={welcome} onClose={() => (location.hash = openChatHash())} />}
    </>
  );
}
