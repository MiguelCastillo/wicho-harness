import { useEffect, useState } from "react";
import { Alert, Box, CircularProgress, Stack, Typography } from "@mui/material";
import { pairByScan, pairDevice } from "../../../shared/api";

// What a device already signed in opens from the QR code. There are two
// shapes of QR, and the page can't tell them apart, so it tries the scan
// first and falls back to the old token (a pairing made on the computer):
// the scan answers 403 for a token that isn't a pending id, and the token
// path answers 403 for a pending id that isn't a token. Either way the right
// one wins. (A pending id is a 24-byte base64url string, like a token, so
// the address alone doesn't say which it is.)
// The scan only approves: the device that showed the code signs itself in
// with the secret it got when it made the code, so this device gets no
// cookie and no name back. The old token signs this device in.
// React runs effects twice in development, and a code works once, so each
// code is sent once and both runs share the answer.
type Result = { kind: "scan" } | { kind: "token"; name: string };
const started = new Map<string, Promise<Result>>();

export default function Pair({ token }: { token: string }) {
  const [state, setState] = useState<"working" | "done" | "failed">("working");
  const [result, setResult] = useState<Result | null>(null);
  const [message, setMessage] = useState("");

  useEffect(() => {
    // The code is used up now; keep it out of the address and the history.
    history.replaceState(null, "", location.pathname);
    let request = started.get(token);
    if (!request)
      started.set(
        token,
        (request = pairByScan(token).then(
          (): Result => ({ kind: "scan" }),
          (e) => {
            // Not a pending id (403), or this device isn't signed in yet (401:
            // the server's gate turns an unsigned device away from the scan
            // before the route runs). A device that isn't signed in is exactly
            // the one the computer's QR is for, so try the old pairing.
            if (e.status !== 403 && e.status !== 401) throw e;
            return pairDevice(token).then((r): Result => ({ kind: "token", name: r.name }));
          },
        )),
      );
    request
      .then((r) => {
        setResult(r);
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
      {state === "done" && result?.kind === "scan" && (
        <Typography>Approved. The other device is signing in now. Opening wicho…</Typography>
      )}
      {state === "done" && result?.kind === "token" && <Typography>Paired {result.name}. Opening wicho…</Typography>}
      {state === "failed" && (
        <Box sx={{ maxWidth: "24rem" }}>
          <Alert severity="error">{message}</Alert>
        </Box>
      )}
    </Stack>
  );
}
