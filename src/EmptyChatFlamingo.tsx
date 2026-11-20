import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A flamingo for the empty chat, a sibling of the hedgehog and the beaver: it stands
// above "How can I help you?" on one thin leg, the other folded up, swaying slowly,
// bobbing its long neck and blinking; now and then it dips its head back to preen.
// Hover it and the head tucks down against its body, then lifts again. Same strip and
// placement as the others, so the message doesn't move.

// A slow sway about the foot on the ground.
const sway = keyframes({
  "0%, 100%": { transform: "rotate(-1.4deg)" },
  "50%": { transform: "rotate(1.4deg)" },
});
// The neck bobs a little about its base.
const bob = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "50%": { transform: "rotate(-3deg)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// An occasional preen: the neck swings back to the wing, nibbles, and lifts again.
const preen = keyframes({
  "0%, 60%, 100%": { transform: "rotate(0deg)" },
  "66%, 70%": { transform: "rotate(-78deg)" },
  "72%": { transform: "rotate(-70deg)" },
  "74%": { transform: "rotate(-78deg)" },
  "76%": { transform: "rotate(-70deg)" },
  "78%": { transform: "rotate(-78deg)" },
  "86%": { transform: "rotate(0deg)" },
});
// The tuck: the head folds down against the body, stays a moment, and lifts.
const tuck = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "30%, 65%": { transform: "rotate(-104deg)" },
});
// Reduced motion: nothing animates (the tuck's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const TUCK_MS = 2600; // the length of the tuck animation above

// A fixed palette, so it reads as a flamingo whatever the theme colour is.
const PINK = "#f08aa0";
const PALE = "#f8bccb";
const DEEP = "#d9627f";
const LEG = "#e0708b";
const DARK = "#2b1a1f";

export default function EmptyChatFlamingo() {
  // Hovering starts a tuck; a timer as long as the tuck clears it, so it finishes even
  // after the pointer has left, can replay, and (with reduced motion, where nothing
  // animates and no animation-end fires) still ends.
  const [tucking, setTucking] = useState(false);
  const tuckNow = () => setTucking(true);
  useEffect(() => {
    if (!tucking) return;
    const t = setTimeout(() => setTucking(false), TUCK_MS);
    return () => clearTimeout(t);
  }, [tucking]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the flamingo is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the flamingo's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .sway": { animation: `${sway} 7s ease-in-out infinite`, ...still },
          "& .neck": {
            animation: `${preen} 14s ease-in-out infinite`,
            ...still,
            ...(tucking && { animation: `${tuck} 2.6s ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .bob": { animation: `${bob} 4s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <g className="sway" style={{ transformOrigin: "44px 64px" }}>
            {/* The standing leg: thin, straight down to a small foot on the ground. */}
            <path className="hit" onMouseEnter={tuckNow} d="M44 44 L44 63" fill="none" stroke={LEG} strokeWidth="1.8" strokeLinecap="round" />
            <path d="M44 63.4 L49.5 63.4" fill="none" stroke={LEG} strokeWidth="1.6" strokeLinecap="round" />
            {/* The folded leg: the knee points back, the foot is tucked up under the belly. */}
            <path
              className="hit"
              onMouseEnter={tuckNow}
              d="M39 44 L33.5 51 L41 50.5"
              fill="none"
              stroke={LEG}
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            {/* The tail: a short point at the back, darker at the tip. */}
            <path d="M24 31 C17 33 12 38 11 42 C17 42 23 41 27 40 Z" fill={PINK} />
            <path d="M11 42 C14 41.5 16 40 17.5 38 C15 38.5 12.5 40 11 42 Z" fill={DEEP} />
            {/* The body: a plump oval with a paler belly and a darker folded wing. */}
            <ellipse className="hit" onMouseEnter={tuckNow} cx="40" cy="34" rx="18" ry="11" fill={PINK} />
            <path d="M26 39 C32 46 48 47 57 40 C50 43 34 44 26 39 Z" fill={PALE} />
            <path d="M24 31 C30 27 44 27 53 32 C49 41 36 43 27 38 C24 36 23 33 24 31 Z" fill={DEEP} />
            <path d="M30 33 C36 31 44 32 49 34 M29 36 C35 35 42 36 46 37.5" fill="none" stroke={PINK} strokeOpacity={0.7} strokeWidth="0.9" strokeLinecap="round" />
            {/* The neck and head swing together about the shoulders. */}
            <g className="neck" style={{ transformOrigin: "52px 30px" }}>
              <g className="bob" style={{ transformOrigin: "52px 30px" }}>
                {/* A long S-curve: forward from the shoulders, back up, forward again. */}
                <path
                  className="hit"
                  onMouseEnter={tuckNow}
                  d="M51 32 C64 31 65 23 57 19 C50 15 52 8 62 7"
                  fill="none"
                  stroke={PINK}
                  strokeWidth="4.2"
                  strokeLinecap="round"
                />
                <path d="M51 30.2 C62 29.5 62.5 23.5 56.5 20.6" fill="none" stroke={PALE} strokeOpacity={0.6} strokeWidth="1" strokeLinecap="round" />
                {/* The head, the eye, and a hooked beak bending down with a black tip. */}
                <g>
                  <circle className="hit" onMouseEnter={tuckNow} cx="63" cy="7" r="3.6" fill={PINK} />
                  <path d="M64.5 4.4 C71 4 76 7 77.6 13 C74.6 10.8 70 10.2 64.8 10.6 Z" fill={PALE} />
                  <path d="M73.2 6.2 C76 7.8 77.5 10.4 77.6 13 C76 11.8 74.4 11.2 72.4 10.8 C73.6 9.6 73.9 7.8 73.2 6.2 Z" fill={DARK} />
                  <g className="eye" style={{ transformOrigin: "64px 6.2px" }}>
                    <circle cx="64" cy="6.2" r="1.2" fill={DARK} />
                    <circle cx="64.4" cy="5.8" r="0.4" fill="#fff" />
                  </g>
                </g>
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
