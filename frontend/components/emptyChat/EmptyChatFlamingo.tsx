import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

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
        // CREATURE_HEIGHT tall; its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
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
        <svg viewBox="0 0 96 64" style={{ display: "block", width: CREATURE_WIDTH, height: CREATURE_HEIGHT, overflow: "visible", pointerEvents: "none" }}>
          <g className="sway" style={{ transformOrigin: "44px 64px" }}>
            {/* The standing leg: long and thin, longer than the body, straight down from under the
                body past a knobbly ankle joint (the "backward knee") to a small foot on the ground. */}
            <path className="hit" onMouseEnter={tuckNow} d="M44 41 L44.4 52 L44 63" fill="none" stroke={LEG} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />
            <circle cx="44.4" cy="52" r="1.25" fill={LEG} />
            <path d="M44 63.1 L49.5 63.1" fill="none" stroke={LEG} strokeWidth="1.6" strokeLinecap="round" />
            {/* The folded leg: the ankle joint points back, the foot is tucked up under the belly. */}
            <path
              className="hit"
              onMouseEnter={tuckNow}
              d="M39 40.5 L33 49.5 L41.5 47.5"
              fill="none"
              stroke={LEG}
              strokeWidth="1.6"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="33" cy="49.5" r="1.1" fill={LEG} />
            {/* The tail: a short point at the back, darker at the tip. */}
            <path d="M24 30 C17 32 12 36 11 40 C17 40 23 39 27 38 Z" fill={PINK} />
            <path d="M11 40 C14 39.5 16 38 17.5 36 C15 36.5 12.5 38 11 40 Z" fill={DEEP} />
            {/* The body: a compact oval (small next to the legs and neck) with a paler belly and a darker folded wing. */}
            <ellipse className="hit" onMouseEnter={tuckNow} cx="40" cy="32.5" rx="17" ry="9" fill={PINK} />
            <path d="M26 35.5 C32 42 47 42.5 55 36.5 C49 39.5 34 40.5 26 35.5 Z" fill={PALE} />
            <path d="M24.5 30 C30 26 44 26 53 30.5 C49 38.5 36 40 27.5 36 C24.5 34.5 23.6 32 24.5 30 Z" fill={DEEP} />
            <path d="M30 31.5 C36 29.5 44 30.5 49 32.5 M29.5 34.5 C35 33.5 42 34.5 46 35.8" fill="none" stroke={PINK} strokeOpacity={0.7} strokeWidth="0.9" strokeLinecap="round" />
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
                {/* The head, the eye, and the beak: straight out from the face, then bent sharply
                    down at the middle, the bent half black. */}
                <g>
                  <circle className="hit" onMouseEnter={tuckNow} cx="63" cy="7" r="3.6" fill={PINK} />
                  <path d="M64.5 4.2 C68.5 3.9 71.5 4.6 73 6.2 C74.8 8 76.6 10.6 77.4 13.6 C75.4 11.8 73 10.8 70.6 10.4 C68.5 10.2 66.5 10.4 64.8 10.6 Z" fill={PALE} />
                  <path d="M72.6 5.7 C74.6 7.6 76.6 10.6 77.4 13.6 C75.8 12.2 74 11.2 72 10.6 C73.3 9.2 73.5 7.4 72.6 5.7 Z" fill={DARK} />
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
