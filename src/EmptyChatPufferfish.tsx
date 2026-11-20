import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A pufferfish for the empty chat, a sibling of the penguin, the flamingo and the others:
// a round, chubby yellow-tan fish above "How can I help you?" that bobs gently, flaps its
// small side fin, wags its tail and blinks, its little spines lying flat along its body.
// Hover it and it puffs up into a bigger round ball with every spine standing out, holds
// that for a moment, then slowly lets the air out. Same strip and placement as the
// others, so the message doesn't move.

// The bob: the whole fish drifts up and down a little.
const bob = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "50%": { transform: "translateY(-1.5px)" },
});
// The tail wags from side to side about where it joins the body.
const wag = keyframes({
  "0%, 100%": { transform: "rotate(-9deg)" },
  "50%": { transform: "rotate(9deg)" },
});
// The side fin flaps quickly back and forth.
const flap = keyframes({
  "0%, 100%": { transform: "rotate(14deg)" },
  "50%": { transform: "rotate(-22deg)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// The puff: swells fast into a ball about the belly line, holds, then slowly deflates.
const puff = keyframes({
  "0%": { transform: "scale(1)" },
  "14%, 55%": { transform: "scale(1.45)" },
  "100%": { transform: "scale(1)" },
});
// The spines stand out while puffed (their resting rotation, lying flat, is set on each).
const stand = keyframes({
  "0%": { transform: "rotate(0deg) rotate(var(--lie))" },
  "14%, 55%": { transform: "rotate(0deg)" },
  "100%": { transform: "rotate(0deg) rotate(var(--lie))" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const PUFF_MS = 3400; // the length of the puff animation above

// A fixed palette, so it reads as a pufferfish whatever the theme colour is.
const TAN = "#e3b559";
const BELLY = "#f6e6b8";
const DARK = "#b9822c";
const INK = "#2b2418";
const WHITE = "#fffaf0";

// The spines: where each sits on the body edge (x, y), which way it points out (degrees
// from straight up), and how far it lies back when flat (negative turns it backward on
// top, positive on the belly).
const SPINES = [
  { x: 32.4, y: 32, a: -38, lie: -70 },
  { x: 40.5, y: 28, a: -16, lie: -70 },
  { x: 48, y: 27, a: 0, lie: -70 },
  { x: 57.3, y: 28.6, a: 20, lie: -70 },
  { x: 64.9, y: 33.1, a: 43, lie: -70 },
  { x: 37, y: 59, a: 24, lie: 70 },
  { x: 29, y: 52.5, a: 53, lie: 70 },
];

export default function EmptyChatPufferfish() {
  // Hovering starts the puff; a timer as long as the animation clears the flag, so it
  // finishes after the pointer leaves, can replay, and (with reduced motion, where
  // nothing animates) still ends.
  const [puffed, setPuffed] = useState(false);
  const puffNow = () => setPuffed(true);
  useEffect(() => {
    if (!puffed) return;
    const t = setTimeout(() => setPuffed(false), PUFF_MS);
    return () => clearTimeout(t);
  }, [puffed]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the fish is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the fish's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .bob": { animation: `${bob} 3.2s ease-in-out infinite`, ...still },
          "& .puff": {
            ...(puffed && { animation: `${puff} ${PUFF_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .spine": {
            ...(puffed && { animation: `${stand} ${PUFF_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .tail": { animation: `${wag} 1.4s ease-in-out infinite`, ...still },
          "& .fin": { animation: `${flap} 0.9s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <g className="bob">
            {/* Puffing swells everything about the belly line, so the ball grows up and out. */}
            <g className="puff" style={{ transformOrigin: "48px 60px" }}>
              {/* The tail fin at the back, wagging about where it joins the body. */}
              <g className="tail" style={{ transformOrigin: "28px 44px" }}>
                <path className="hit" onMouseEnter={puffNow} d="M28 40 C22 36 17 33 14 34 C17 40 17 48 14 54 C17 55 22 52 28 48 Z" fill={DARK} />
              </g>
              {/* The body: a round tan ball with a paler belly underneath. */}
              <ellipse className="hit" onMouseEnter={puffNow} cx="48" cy="44" rx="22" ry="17" fill={TAN} />
              <path d="M27 48 C36 58 60 59 69 48 C66 56 58 61 48 61 C38 61 30 56 27 48 Z" fill={BELLY} />
              {/* A few spines, lying flat along the body until it puffs. */}
              {SPINES.map((s, i) => (
                <g key={i} transform={`translate(${s.x} ${s.y}) rotate(${s.a})`}>
                  <path
                    className="spine"
                    d="M-1.6 0.6 L0 -4 L1.6 0.6 Z"
                    fill={DARK}
                    style={{ transformOrigin: "0px 0px", transform: `rotate(${s.lie}deg)`, ["--lie" as string]: `${s.lie}deg` }}
                  />
                </g>
              ))}
              {/* The small side fin, flapping about its root. */}
              <g className="fin" style={{ transformOrigin: "50px 47px" }}>
                <path className="hit" onMouseEnter={puffNow} d="M51 44 C45 43 40 47 39 52 C44 53 50 51 53 48 Z" fill={DARK} />
              </g>
              {/* The big eye with a dark ring, and a pale glint. */}
              <g className="eye" style={{ transformOrigin: "60px 38px" }}>
                <circle cx="60" cy="38" r="5.6" fill={INK} />
                <circle cx="60" cy="38" r="4.1" fill={WHITE} />
                <circle cx="60.9" cy="38.2" r="2.3" fill={INK} />
                <circle cx="61.6" cy="37.3" r="0.8" fill={WHITE} />
              </g>
              {/* The tiny pursed mouth at the front. */}
              <ellipse cx="69.6" cy="46" rx="1.7" ry="1.4" fill="#a2552e" />
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
