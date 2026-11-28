import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, CircularProgress, FormControlLabel, IconButton, MenuItem, Paper, Stack, Switch, TextField, Tooltip, Typography } from "@mui/material";
import CheckIcon from "@mui/icons-material/Check";
import CloseIcon from "@mui/icons-material/Close";
import ContentCopyOutlinedIcon from "@mui/icons-material/ContentCopyOutlined";
import SmartphoneOutlinedIcon from "@mui/icons-material/SmartphoneOutlined";
import { type PhoneInfo, createPairing, getPhone, removeDevice, setOtherDevices } from "../../../shared/api";
import { copyText } from "../../lib/clipboard";
import QrCode from "./QrCode";

const when = (t: number) => new Date(t).toLocaleString([], { dateStyle: "medium", timeStyle: "short" });
const minutes = (ms: number) => `${Math.floor(ms / 60000)}:${String(Math.floor((ms % 60000) / 1000)).padStart(2, "0")}`;

// Settings → Paired sessions: a code that signs a device in (see
// backend/sessions/pairedSessions.ts), and the devices that are signed in.
export default function PairedSessionsSection() {
  const [info, setInfo] = useState<PhoneInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [address, setAddress] = useState("");
  const [code, setCode] = useState<{ token: string; code: string; expiresAt: number } | null>(null);
  // Which copy button just worked, so it can say "Copied" for a moment.
  const [copied, setCopied] = useState<"code" | "address" | null>(null);
  const [now, setNow] = useState(Date.now());
  const [paired, setPaired] = useState<string | null>(null);
  // How many devices there were when the code was made: one more means it was used.
  const before = useRef(0);

  const refresh = () =>
    getPhone()
      .then((i) => {
        setInfo(i);
        setAddress((a) => (i.addresses.some((x) => x.address === a) ? a : (i.addresses[0]?.address ?? "")));
        return i;
      })
      .catch((e) => {
        setError(e.message);
        return null;
      });

  useEffect(() => void refresh(), []);

  // While a code is showing: count down, and watch for the phone using it.
  useEffect(() => {
    if (!code) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      refresh().then((i) => {
        if (i && i.devices.length > before.current) {
          setPaired(i.devices.at(-1)!.name);
          setCode(null);
        }
      });
    }, 2000);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [code]);

  const copy = (what: "code" | "address", text: string) =>
    void copyText(text).then((ok) => {
      if (ok) {
        setCopied(what);
        setTimeout(() => setCopied((c) => (c === what ? null : c)), 2000);
      }
    });

  const show = () => {
    setError(null);
    setPaired(null);
    setCopied(null);
    before.current = info?.devices.length ?? 0;
    createPairing()
      .then((c) => {
        setNow(Date.now());
        setCode(c);
      })
      .catch((e) => setError(e.message));
  };

  const remove = (id: string) =>
    removeDevice(id)
      .then(refresh)
      .catch((e) => setError(e.message));

  const allow = (on: boolean) => {
    setError(null);
    if (!on) setCode(null);
    setOtherDevices(on)
      .then(refresh)
      .catch((e) => setError(e.message));
  };

  // This page is on a paired phone, not the computer: the only thing it can
  // do is sign this device out. The server drops the device from its list and
  // expires the cookie; the page just goes back to the chat.
  const signOut = () => {
    setError(null);
    fetch("/api/phone/sign-out", { method: "POST" })
      .then((r) => {
        if (!r.ok) throw new Error(`Sign out: ${r.status}`);
        location.hash = "";
      })
      .catch((e) => setError(e.message));
  };

  const left = code ? code.expiresAt - now : 0;
  // The address the other device opens; the QR adds the token to it, and the
  // typed code goes in the pairing page instead.
  const base = info && address ? `${location.protocol}//${address}:${info.port}` : "";
  const url = code && base ? `${base}/#/pair/${code.token}` : "";

  if (info && !info.local)
    return (
      <Stack spacing={3}>
        <Box>
          <Typography variant="h5">Pairing</Typography>
          <Typography color="text.secondary">This device is signed in to wicho</Typography>
        </Box>
        {error && (
          <Alert severity="error" onClose={() => setError(null)}>
            {error}
          </Alert>
        )}
        <Button variant="contained" startIcon={<SmartphoneOutlinedIcon />} onClick={signOut}>
          Sign out this device
        </Button>
      </Stack>
    );

  return (
    <Stack spacing={3}>
      <Box>
        <Typography variant="h5">Pairing</Typography>
        <Typography color="text.secondary">
          Pair a device by scanning a code or typing a short code. The device must be on the same network as this
          computer. The code works once, for five minutes.
        </Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}
      {paired && (
        <Alert severity="success" onClose={() => setPaired(null)}>
          Paired {paired}.
        </Alert>
      )}

      {!info ? (
        <CircularProgress sx={{ alignSelf: "center" }} />
      ) : (
        <FormControlLabel
          control={<Switch checked={info.otherDevices} onChange={(e) => allow(e.target.checked)} />}
          label="Let other devices connect"
        />
      )}

      {info && !info.reachable ? (
        <Alert severity="info">
          Only this computer can reach wicho. Turn on "Let other devices connect" so a phone can pair. Turning it off
          again closes the connections from other devices; paired phones stay paired and can connect again once it is on.
        </Alert>
      ) : !info ? null : info.addresses.length === 0 ? (
        <Alert severity="warning">This computer has no network address to reach it by. Connect it to a network first.</Alert>
      ) : (
        <Stack spacing={2} sx={{ alignItems: "flex-start" }}>
          {info.addresses.length > 1 && (
            <TextField select size="small" label="Network" value={address} onChange={(e) => setAddress(e.target.value)} sx={{ minWidth: "16rem" }}>
              {info.addresses.map((a) => (
                <MenuItem key={a.address} value={a.address}>
                  {a.address} ({a.name})
                </MenuItem>
              ))}
            </TextField>
          )}
          {code && left > 0 ? (
            <Stack spacing={2}>
              <Stack direction="row" spacing={3} sx={{ alignItems: "flex-start" }}>
                <Box>
                  <QrCode text={url} label="QR code that pairs a phone with wicho" />
                  <Typography variant="body2" color="text.secondary">
                    Scan it with your phone's camera.
                  </Typography>
                </Box>
                <Stack spacing={1.5} sx={{ pt: 1 }}>
                  <Typography variant="body2" color="text.secondary">
                    Or type this code in on the other device:
                  </Typography>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <Typography variant="h4" sx={{ fontFamily: "monospace", letterSpacing: "0.15em" }}>
                      {code.code}
                    </Typography>
                    <Tooltip title={copied === "code" ? "Copied" : "Copy the code"}>
                      <IconButton size="small" onClick={() => copy("code", code.code)} aria-label="Copy the code">
                        {copied === "code" ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyOutlinedIcon fontSize="small" />}
                      </IconButton>
                    </Tooltip>
                  </Stack>
                  <Stack direction="row" spacing={1} sx={{ alignItems: "center" }}>
                    <Typography variant="body2" sx={{ fontFamily: "monospace", minWidth: 0, overflow: "hidden", textOverflow: "ellipsis" }}>
                      {base}
                    </Typography>
                    <Tooltip title={copied === "address" ? "Copied" : "Copy the address"}>
                      <IconButton size="small" onClick={() => copy("address", base)} aria-label="Copy the address">
                        {copied === "address" ? <CheckIcon fontSize="small" color="success" /> : <ContentCopyOutlinedIcon fontSize="small" />}
                      </IconButton>
                    </Tooltip>
                  </Stack>
                </Stack>
              </Stack>
              <Typography variant="body2" color="text.secondary">
                Expires in {minutes(left)}.
              </Typography>
              <Button size="small" onClick={show}>
                New code
              </Button>
            </Stack>
          ) : (
            <>
              {code && <Alert severity="warning">That code expired.</Alert>}
              <Button variant="contained" startIcon={<SmartphoneOutlinedIcon />} onClick={show}>
                Show QR code
              </Button>
            </>
          )}
        </Stack>
      )}

      {info && info.devices.length > 0 && (
        <Box>
          <Typography variant="subtitle2" sx={{ mb: 1 }}>
            Devices
          </Typography>
          <Stack spacing={1}>
            {info.devices.map((d) => (
              <Paper key={d.id} variant="outlined" sx={{ display: "flex", alignItems: "center", gap: 1.5, px: 2, py: 1 }}>
                <SmartphoneOutlinedIcon color="action" />
                <Box sx={{ flexGrow: 1, minWidth: 0 }}>
                  <Typography variant="body1">{d.name}</Typography>
                  <Typography variant="caption" color="text.secondary">
                    Paired {when(d.pairedAt)} · last used {when(d.lastSeen)}
                  </Typography>
                </Box>
                <Tooltip title="Sign this device out">
                  <IconButton size="small" onClick={() => remove(d.id)} aria-label={`Remove ${d.name}`}>
                    <CloseIcon fontSize="small" />
                  </IconButton>
                </Tooltip>
              </Paper>
            ))}
          </Stack>
        </Box>
      )}
    </Stack>
  );
}
