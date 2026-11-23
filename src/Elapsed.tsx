import { useEffect, useRef, useState } from "react";
import { Typography, type TypographyProps } from "@mui/material";

export interface StreamRate {
  pieces: number;
  // performance.now() of the round's first piece; 0 until it arrives.
  first: number;
}

// Time since `since`, in whole seconds ("42s", "1m 05s"), updated every second,
// and with `rate`, the current round's tokens per second once it has streamed
// for a second (so the wait before the first token doesn't count). Other
// props go to the Typography.
export default function Elapsed({ since, rate, ...rest }: { since: number; rate?: { current: StreamRate } } & TypographyProps) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const sec = Math.max(0, Math.floor((now - since) / 1000));
  const r = rate?.current;
  const streamedFor = r?.first ? (performance.now() - r.first) / 1000 : 0;
  const speed = r && streamedFor >= 1 ? ` · ${Math.round(r.pieces / streamedFor)} tps (client)` : "";
  const label = (sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`) + speed;
  // Keep the timer's box from changing width as it ticks, so it never shifts
  // whatever sits beside it. Fonts without equal-width digits make "56s" wider
  // than "57s", and "0" is not always the widest digit, so a width in `ch` is
  // not enough. Instead the box is sized by hidden copies of the longest text
  // so far, one per digit with every digit replaced by it ("000s", "111s", ...):
  // stacked in one grid cell, the cell is as wide as the widest of them. The
  // visible text sits right-aligned in the same cell. The box only grows, when
  // the text gets longer (at 10s, 1m, or when the speed appears).
  const longest = useRef("00s");
  if (label.length > longest.current.length) longest.current = label;
  const stacked = { gridArea: "1 / 1" };
  return (
    <Typography
      component="span"
      variant="inherit"
      {...rest}
      sx={{ fontVariantNumeric: "tabular-nums", display: "inline-grid", ...rest.sx }}
    >
      <span style={{ ...stacked, textAlign: "right" }}>{label}</span>
      {"0123456789".split("").map((d) => (
        <span key={d} aria-hidden style={{ ...stacked, visibility: "hidden", whiteSpace: "pre" }}>
          {longest.current.replace(/\d/g, d)}
        </span>
      ))}
    </Typography>
  );
}
