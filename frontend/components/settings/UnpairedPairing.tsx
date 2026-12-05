import { useEffect, useRef, useState } from "react";
import { Alert, Box, Button, Divider, LinearProgress, Stack, TextField, Typography } from "@mui/material";
import SmartphoneOutlinedIcon from "@mui/icons-material/SmartphoneOutlined";
import { claimPairing, createPendingPairing, pairingStatus, pairByCode } from "../../../shared/api";
import QrCode from "./QrCode";

// What a device that isn't signed in yet sees: a QR code it makes itself.
// A device already signed in to wicho scans it, and that scan approves the
// code; this page then claims its own cookie with the secret it got when it
// made the code. The id in the QR is not a secret — the scanner's cookie is
// what approves — so this page can make one and poll its status without a
// cookie. The secret lives only in this component's state.
// Below the QR, the typed short code from the computer's pairing page stays
// as a second option.
export default function UnpairedPairing() {
  const [pending, setPending] = useState<{ id: string; secret: string; expiresAt: number } | null>(null);
  // claiming: a scan approved the code and the claim is on its way.
  // failed: the claim was refused; the error says why and a new code is offered.
  const [status, setStatus] = useState<"waiting" | "claiming" | "paired" | "expired" | "failed">("waiting");
  const [error, setError] = useState<string | null>(null);
  // The typed-code option.
  const [code, setCode] = useState("");
  const [codeBusy, setCodeBusy] = useState(false);
  const [codeError, setCodeError] = useState<string | null>(null);
  const [codeDone, setCodeDone] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  // Once any poll saw "used", the scan landed and the claim decides the
  // outcome; a later "expired" answer (a poll still in flight, or the code
  // already spent) must not show "That code expired" or claim twice.
  const usedSeen = useRef(false);

  const makeCode = () => {
    setError(null);
    setStatus("waiting");
    usedSeen.current = false;
    createPendingPairing()
      .then((p) => setPending(p))
      .catch((e) => setError(e.message));
  };

  useEffect(makeCode, []);

  // Poll the status while waiting: the page has no other push channel (the
  // session events need a cookie, and this device doesn't have one yet).
  useEffect(() => {
    if (!pending || status !== "waiting") return;
    timer.current = setInterval(() => {
      pairingStatus(pending.id)
        .then((s) => {
          // The server is the only clock that matters here: it made the code
          // and knows whether it is still alive. The page must not decide
          // "expired" from its own clock — a device whose clock runs ahead of
          // the server would call a fresh code expired and stop polling, so a
          // scan could never be seen (see the pairing log, 2026-11-28).
          if (usedSeen.current) return;
          if (s.status === "used") {
            // A scan approved the code: claim this device's cookie. Only a
            // claim that succeeded means this device is signed in.
            usedSeen.current = true;
            setStatus("claiming");
            claimPairing(pending.id, pending.secret)
              .then(() => setStatus("paired"))
              .catch((e) => {
                setError(e.message);
                setStatus("failed");
              });
          } else if (s.status === "expired") {
            setStatus("expired");
          }
        })
        .catch(() => {});
    }, 1000);
    return () => {
      if (timer.current) clearInterval(timer.current);
    };
  }, [pending, status]);

  // When it becomes paired (the claim set the cookie), reload the app: the
  // page can use the api now.
  useEffect(() => {
    if (status !== "paired") return;
    const t = setTimeout(() => location.reload(), 1200);
    return () => clearTimeout(t);
  }, [status]);

  const submitCode = () => {
    setCodeError(null);
    setCodeBusy(true);
    pairByCode(code.trim())
      .then((r) => setCodeDone(r.name))
      .catch((e) => setCodeError(e.message))
      .finally(() => setCodeBusy(false));
  };

  const base = `${location.protocol}//${location.hostname}:${location.port}`;
  const url = pending ? `${base}/#/pair/${pending.id}` : "";

  return (
    <Stack spacing={3} sx={{ alignItems: "center", textAlign: "center", p: 3, mt: 8 }}>
      <Box>
        <Typography variant="h5">wicho</Typography>
        <Typography color="text.secondary">This device isn't signed in yet.</Typography>
      </Box>

      {error && (
        <Alert severity="error" onClose={() => setError(null)}>
          {error}
        </Alert>
      )}

      {status === "paired" && (
        <Alert severity="success">
          Paired. Opening wicho…
        </Alert>
      )}

      {status === "expired" && (
        <Alert severity="warning">That code expired.</Alert>
      )}

      {pending && status !== "expired" && status !== "failed" && (
        <Stack spacing={2} sx={{ alignItems: "center", width: "100%", maxWidth: "18rem" }}>
          <QrCode text={url} label="QR code to scan with a device already signed in to wicho" />
          {status === "paired" || status === "claiming" ? (
            // The QR stays on screen while the claim runs and the reload is
            // about to fire, so the page never sits on a bare text screen.
            <LinearProgress sx={{ width: "100%" }} />
          ) : (
            <>
              <Typography variant="body1">Scan this with a device already signed in to wicho.</Typography>
              <Typography variant="body2" color="text.secondary">
                Waiting for a scan…
              </Typography>
            </>
          )}
        </Stack>
      )}

      {(status === "expired" || status === "failed" || (error && !pending)) && (
        <Button variant="contained" startIcon={<SmartphoneOutlinedIcon />} onClick={makeCode}>
          New code
        </Button>
      )}

      <Divider sx={{ width: "100%", maxWidth: "24rem" }} />

      <Stack spacing={2} sx={{ width: "100%", maxWidth: "24rem" }}>
        <Typography variant="body2" color="text.secondary">
          Or type the code from the computer's Pairing page:
        </Typography>
        {codeDone ? (
          <Alert severity="success">Paired {codeDone}. Opening wicho…</Alert>
        ) : (
          <Stack direction="row" spacing={1}>
            <TextField
              size="small"
              value={code}
              onChange={(e) => setCode(e.target.value.slice(0, 6).toUpperCase())}
              placeholder="e.g. ABC123"
              sx={{ flex: 1, fontFamily: "monospace", textTransform: "uppercase" }}
              onKeyDown={(e) => e.key === "Enter" && code.length === 6 && submitCode()}
            />
            <Button variant="contained" onClick={submitCode} disabled={code.trim().length !== 6 || codeBusy}>
              {codeBusy ? "…" : "Pair"}
            </Button>
          </Stack>
        )}
        {codeError && (
          <Alert severity="error" onClose={() => setCodeError(null)}>
            {codeError}
          </Alert>
        )}
      </Stack>
    </Stack>
  );
}
