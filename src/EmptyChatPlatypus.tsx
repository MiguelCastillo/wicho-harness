import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A platypus for the empty chat, a sibling of the beaver, the penguin and the others:
// it sits low above "How can I help you?" and paddles slowly, its webbed feet taking turns,
// its flat tail swishing, its body bobbing a little and its eye blinking now and then.
// Hover it and it dips its bill down and wiggles it as if diving, then lifts it again.
// Same strip and placement as the others, so the message doesn't move.

// The body bobs up and down a little.
const bob = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "50%": { transform: "translateY(-1.2px)" },
});
// The feet take turns paddling: each one swings back and forth, half a cycle apart.
const paddleA = keyframes({
  "0%, 100%": { transform: "rotate(-14deg)" },
  "50%": { transform: "rotate(14deg)" },
});
const paddleB = keyframes({
  "0%, 100%": { transform: "rotate(14deg)" },
  "50%": { transform: "rotate(-14deg)" },
});
// The tail swishes from side to side (seen from the side, it tips up and down about its root).
const swish = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(6deg)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// The dive: the head tips down on the neck, the bill wiggles, then it lifts again.
const dive = keyframes({
  "0%": { transform: "rotate(0deg)" },
  "20%": { transform: "rotate(26deg)" },
  "30%": { transform: "rotate(20deg)" },
  "40%": { transform: "rotate(30deg)" },
  "50%": { transform: "rotate(20deg)" },
  "60%": { transform: "rotate(30deg)" },
  "70%": { transform: "rotate(22deg)" },
  "88%": { transform: "rotate(-5deg)" },
  "100%": { transform: "rotate(0deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const DIVE_MS = 1600; // the length of the dive animation above

// A fixed palette, so it reads as a platypus whatever the theme colour is.
const FUR = "#7a5236";
const FUR_DARK = "#5c3b25";
const BELLY = "#b99572";
const BILL = "#7d746a";
const BILL_DARK = "#5f574f";
const FOOT = "#a4825f";
const EYE = "#1c1612";

export default function EmptyChatPlatypus() {
  // Hovering starts a dive; a timer as long as the animation clears the flag, so it finishes
  // even after the pointer has left, can replay, and (with reduced motion, where nothing
  // animates and no animation-end fires) still ends.
  const [diving, setDiving] = useState(false);
  const diveNow = () => setDiving(true);
  useEffect(() => {
    if (!diving) return;
    const t = setTimeout(() => setDiving(false), DIVE_MS);
    return () => clearTimeout(t);
  }, [diving]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the platypus is 64px of strip); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the platypus's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .bob": { animation: `${bob} 3.4s ease-in-out infinite`, ...still },
          "& .tail": { animation: `${swish} 3s ease-in-out infinite`, ...still },
          "& .footA": { animation: `${paddleA} 2.4s ease-in-out infinite`, ...still },
          "& .footB": { animation: `${paddleB} 2.4s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .head": {
            ...(diving && { animation: `${dive} ${DIVE_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          {/* A few water ripples under the feet. */}
          <path d="M6 63 L20 63 M72 63 L88 63" stroke="#8fb3c4" strokeWidth="0.8" strokeLinecap="round" opacity="0.7" />
          {/* The far feet, behind the body, a shade darker. */}
          <path d="M26 52 L34 52 L35 58 C40 59 43 62 41 64 C37 64.6 31 64.6 25 64 C27 61 27 57 26 52 Z" fill={FUR_DARK} />
          <path d="M48 52 L56 52 L57 58 C62 59 65 62 63 64 C59 64.6 53 64.6 47 64 C49 61 49 57 48 52 Z" fill={FUR_DARK} />
          <g className="bob" style={{ transformOrigin: "48px 64px" }}>
            {/* The tail: a broad flat paddle dragging behind, hinged where it meets the body, with a crosshatch texture. */}
            <g className="tail" style={{ transformOrigin: "24px 46px" }}>
              <path className="hit" onMouseEnter={diveNow} d="M24 40 C16 38 7 40 4 46 C2.6 51 6 55 12 55.4 C17 55.6 21 53 25 50 Z" fill={FUR_DARK} />
              <path d="M7 44 L13 53 M11 41.6 L18 52 M16 40.6 L22 49 M5 49 L9 54 M7 52 L14 43 M11 54 L19 43 M16 53 L23 44" stroke={FUR} strokeWidth="0.7" fill="none" strokeLinecap="round" />
            </g>
            {/* The body: plump and furry, with a paler belly. */}
            <path className="hit" onMouseEnter={diveNow} d="M18 42 C15 24 30 10 46 10 C62 10 69 22 69 38 C69 52 58 58 44 58 C30 58 19 54 18 42 Z" fill={FUR} />
            <path d="M24 49 C30 56 56 58 66 46 C66 54 58 58.4 44 58.4 C32 58.4 25 55 24 49 Z" fill={BELLY} />
            {/* Fur strokes over the back and flank. */}
            <path d="M26 24 C28 22.4 30 22 32 22.4 M38 15 C40 14 42 14 44 14.4 M50 14 C52 14.2 54 15 55.6 16.2 M30 34 C32 33 34 33 36 33.6 M44 28 C46 27 48 27 50 27.6 M54 36 C56 35.4 58 35.6 59.6 36.4 M24 42 C26 41.4 28 41.6 29.6 42.4" stroke={FUR_DARK} strokeWidth="1" fill="none" strokeLinecap="round" />
            {/* The near feet: short stubby legs with big webbed paddles, swinging in turns. */}
            {/* The feet are drawn 2.8 up so that, swinging, their toes stay inside the strip. */}
            <g className="footA" style={{ transformOrigin: "37px 55px" }}>
              <g transform="translate(0 -2.8)">
                <path className="hit" onMouseEnter={diveNow} d="M31 50 L42 50 L43 57 C49 58 52 61.6 50 64 C45 64.8 37 64.8 29 64 C31 61 32 56 31 50 Z" fill={FOOT} />
                <path d="M44 61 L38.4 63.8 M46.6 62.4 L41 64.2 M38 62.6 L34 64" stroke={FUR_DARK} strokeWidth="0.7" strokeLinecap="round" />
              </g>
            </g>
            <g className="footB" style={{ transformOrigin: "58px 55px" }}>
              <g transform="translate(0 -2.8)">
                <path className="hit" onMouseEnter={diveNow} d="M52 50 L63 50 L64 57 C70 58 73 61.6 71 64 C66 64.8 58 64.8 50 64 C52 61 53 56 52 50 Z" fill={FOOT} />
                <path d="M65 61 L59.4 63.8 M67.6 62.4 L62 64.2 M59 62.6 L55 64" stroke={FUR_DARK} strokeWidth="0.7" strokeLinecap="round" />
              </g>
            </g>
            {/* The head and bill swing together on the neck when it dives. */}
            <g className="head" style={{ transformOrigin: "62px 34px" }}>
              <path className="hit" onMouseEnter={diveNow} d="M58 17 C64 10 77 12 78 23 C79 33 72 38 63 37 C57 35 54 24 58 17 Z" fill={FUR} />
              <path d="M60 20 C62 18.6 64 18.4 66 18.8 M62 29 C63.6 28 65.4 28 67 28.6" stroke={FUR_DARK} strokeWidth="0.9" fill="none" strokeLinecap="round" />
              {/* The big flat duck-like bill: wide, with a darker lower edge and two nostrils. */}
              <path className="hit" onMouseEnter={diveNow} d="M74 24.4 C82 22.6 90 24 93.4 28 C95 30 94.4 32.4 92.6 33.4 C88 35.6 80 35.8 74 35 Z" fill={BILL} />
              <path d="M74.4 33.6 C80 35 88 34.6 92.8 32.6 C91 35.4 83 37.4 74.6 36.4 Z" fill={BILL_DARK} />
              <ellipse cx="87.4" cy="26.8" rx="1.1" ry="0.7" fill={BILL_DARK} />
              <ellipse cx="90.6" cy="27.8" rx="1" ry="0.65" fill={BILL_DARK} />
              <g className="eye" style={{ transformOrigin: "69px 22px" }}>
                <circle cx="69" cy="22" r="2" fill={EYE} />
                <circle cx="69.7" cy="21.3" r="0.65" fill="#f6f1ea" />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
