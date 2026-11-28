import { useEffect, useState } from "react";
import { Alert, Box, CircularProgress, Stack, Typography } from "@mui/material";
import { pairByScan, pairDevice } from "../../../shared/api";

// What a device already signed in opens from the QR code: it signs this
// device in, then loads the app. There are two shapes of QR, and the page
// can't tell them apart, so it tries the scan first and falls back to the
// old token (a pairing made on the computer): the scan answers 403 for a
// token that isn't a pending id, and the token path answers 403 for a
// pending id that isn't a token. Either way the right one wins. (A pending
// id is a 24-byte base64url string, like a token, so the address alone
// doesn't say which it is.)
// The scan is what authorizes: this device's cookie. No secret travels in
// the QR.
// React runs effects twice in development, and a code works once, so each
// code is sent once and both runs share the answer.
const started = new Map<string, Promise<{ ok: true; name: string }>>();

export default function Pair({ token }: { token: string }) {
  const [state, setState] = useState<"working" | "done" | "failed">("working");
  const [message, setMessage] = useState("");

  useEffect(() => {
    // The code is used up now; keep it out of the address and the history.
    history.replaceState(null, "", location.pathname);
    let request = started.get(token);
    if (!request)
      started.set(
        token,
        (request = pairByScan(token).catch((e) => {
          // Not a pending id (or this device isn't signed in, in which case
          // the token path fails the same way): try the old pairing.
          if (e.status !== 403) throw e;
          return pairDevice(token);
        })),
      );
    request
      .then((r) => {
        setMessage(r.name);
        setState("done");
        setTimeout(() => location.replace(location.pathname), 1200);
      })
      .catch((e) => {
        setMessage(e.message);
        setState("failed");
      });
  }, [token]);

  return (
    <Stack spacing={2} sx={{ alignItems: "center", textAlign: "center", p: 3, mt: 8 }}>
      <Typography variant="h5">wicho</Typography>
      {state === "working" && <CircularProgress />}
      {state === "done" && <Typography>Paired {message}. Opening wicho…</Typography>}
      {state === "failed" && (
        <Box sx={{ maxWidth: "24rem" }}>
          <Alert severity="error">{message}</Alert>
        </Box>
      )}
    </Stack>
  );
}
