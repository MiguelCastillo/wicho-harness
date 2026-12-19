import { useEffect, useRef, useState } from "react";
import { Typography, type TypographyProps } from "@mui/material";

// How fast a round is streaming: pieces so far and the ms from its first piece
// to its latest one (the harness sets it on the round's message, see
// ChatMessage.rate). llama.cpp streams about one token per piece.
export interface StreamRate {
  pieces: number;
  ms: number;
}

// Time since `since`, in whole seconds ("42s", "1m 05s"), updated every second,
// and with `rate`, the round's tokens per second once it has streamed for a
// second (so the wait before the first token doesn't count). The speed comes
// after the time ("42s · 25 tps"), or before it with `speedFirst` ("25 tps ·
// 42s"), which keeps the time at the right edge when the speed comes and goes.
// Other props go to the Typography.
export default function Elapsed({
  since,
  rate,
  speedFirst,
  ...rest
}: { since: number; rate?: StreamRate; speedFirst?: boolean } & TypographyProps) {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const sec = Math.max(0, Math.floor((now - since) / 1000));
  const speed = rate && rate.ms >= 1000 ? `${Math.round(rate.pieces / (rate.ms / 1000))} tps` : "";
  const time = sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${String(sec % 60).padStart(2, "0")}s`;
  const label = !speed ? time : speedFirst ? `${speed} · ${time}` : `${time} · ${speed}`;
  // Keep the timer's box from changing width as it ticks, so it never shifts
  // whatever sits beside it. Fonts without equal-width digits make "56s" wider
  // than "57s", and "0" is not always the widest digit, so a width in `ch` is
  // not enough. Instead the box is sized by hidden copies of the longest text
  // so far, one per digit with every digit replaced by it ("000s", "111s", ...):
  // stacked in one grid cell, the cell is as wide as the widest of them. The
  // visible text sits right-aligned in the same cell. The box only grows, when
  // the text gets longer (at 10s, 1m, or when the speed appears); it gives the
  // speed's room back once the speed is gone (a round ended), or the time would
  // sit far from whatever is beside it, like the arrow of an open live line.
  const longest = useRef("00s");
  if (!speed && longest.current.includes("tps")) longest.current = label;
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
