import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A penguin for the empty chat, a sibling of the flamingo, the hedgehog and the beaver:
// it stands above "How can I help you?" and waddles gently from side to side, its feet
// taking turns, blinking now and then and lifting its beak every so often. Hover it and
// it flaps its flippers and hops once. Same strip and placement as the others, so the
// message doesn't move.

// The waddle: the whole bird rocks side to side about its feet.
const waddle = keyframes({
  "0%, 100%": { transform: "rotate(-3deg)" },
  "50%": { transform: "rotate(3deg)" },
});
// The feet take turns lifting, in step with the rocking (one foot per half).
const stepA = keyframes({
  "0%, 50%, 100%": { transform: "translateY(0)" },
  "25%": { transform: "translateY(-1.6px)" },
});
const stepB = keyframes({
  "0%, 50%, 100%": { transform: "translateY(0)" },
  "75%": { transform: "translateY(-1.6px)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// An occasional beak lift: the head tips up, holds a moment, and settles.
const lift = keyframes({
  "0%, 62%, 100%": { transform: "rotate(0deg)" },
  "68%, 78%": { transform: "rotate(-14deg)" },
  "86%": { transform: "rotate(0deg)" },
});
// The flap: the flipper swings out and in, quickly, a few times.
const flap = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "12%, 36%, 60%": { transform: "rotate(-62deg)" },
  "24%, 48%, 72%": { transform: "rotate(8deg)" },
  "84%": { transform: "rotate(0deg)" },
});
// The hop: one jump up and back down, with a small squash on landing.
const hop = keyframes({
  "0%, 100%": { transform: "translateY(0) scaleY(1)" },
  "35%": { transform: "translateY(-9px) scaleY(1.03)" },
  "70%": { transform: "translateY(0) scaleY(0.95)" },
  "85%": { transform: "translateY(0) scaleY(1)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const HOP_MS = 1100; // the length of the flap and hop animations above

// A fixed palette, so it reads as a penguin whatever the theme colour is.
const BLACK = "#22262e";
const WHITE = "#f6f4ef";
const ORANGE = "#f29a2e";
const DEEP = "#d97a12";

export default function EmptyChatPenguin() {
  // Hovering starts a flap and hop; a timer as long as the animation clears the flag, so
  // it finishes even after the pointer has left, can replay, and (with reduced motion,
  // where nothing animates and no animation-end fires) still ends.
  const [flapping, setFlapping] = useState(false);
  const flapNow = () => setFlapping(true);
  useEffect(() => {
    if (!flapping) return;
    const t = setTimeout(() => setFlapping(false), HOP_MS);
    return () => clearTimeout(t);
  }, [flapping]);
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
        // Only the penguin's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .waddle": { animation: `${waddle} 1.8s ease-in-out infinite`, ...still },
          "& .hopper": {
            ...(flapping && { animation: `${hop} ${HOP_MS}ms ease-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .footA": { animation: `${stepA} 1.8s ease-in-out infinite`, ...still },
          "& .footB": { animation: `${stepB} 1.8s ease-in-out infinite`, ...still },
          "& .head": { animation: `${lift} 12s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .flipper": {
            ...(flapping && { animation: `${flap} ${HOP_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ display: "block", width: CREATURE_WIDTH, height: CREATURE_HEIGHT, overflow: "visible", pointerEvents: "none" }}>
          <g className="waddle" style={{ transformOrigin: "48px 64px" }}>
            <g className="hopper" style={{ transformOrigin: "48px 64px" }}>
              {/* The feet: two orange paddles tucked under the body and pointing forward, one
                  lifting while the other is down. Drawn first so the body sits on top of them. */}
              <g className="footA">
                <path className="hit" onMouseEnter={flapNow} d="M40 60 C46 59 52 60.6 54 62.8 C54.2 64 52 64 40 64 C38.6 64 38.6 60.6 40 60 Z" fill={DEEP} />
              </g>
              <g className="footB">
                <path className="hit" onMouseEnter={flapNow} d="M49 60 C55 59 61 60.6 63 62.8 C63.2 64 61 64 49 64 C47.6 64 47.6 60.6 49 60 Z" fill={ORANGE} />
              </g>
              {/* A short tail tucked low at the back. */}
              <path d="M34 54 C30 56.5 28.6 60.4 30 62 C33.6 62.2 37.4 61 40 58.6 Z" fill={BLACK} />
              {/* The body: a plump upright egg, widest low down, with a black back. */}
              <path className="hit" onMouseEnter={flapNow} d="M47 20 C57 20 62 30 63 40 C64.4 52 60 61.4 47 61.4 C34 61.4 29.6 52 31 40 C32 30 37 20 47 20 Z" fill={BLACK} />
              {/* The white belly: one smooth oval down the front, from under the chin to the feet. */}
              <path d="M53.5 24 C59.6 27 62.6 39 61.8 49 C61.2 57 56.6 60.4 50.4 60.4 C45.6 60.4 43.4 57.8 44.2 53.6 C46.6 45 48.8 32 53.5 24 Z" fill={WHITE} />
              {/* The head swings together with the beak when it lifts. It overlaps the top of the
                  body, so the two read as one shape with no neck. */}
              <g className="head" style={{ transformOrigin: "50px 26px" }}>
                <circle className="hit" onMouseEnter={flapNow} cx="49" cy="17" r="11" fill={BLACK} />
                {/* A soft rosy cheek under the eye. */}
                <ellipse cx="53.6" cy="20.4" rx="1.9" ry="1.15" fill="#f08a8a" opacity={0.7} />
                {/* The beak: a short pointed wedge, orange on top with a darker lower half. */}
                <path d="M58.5 14.6 C63 14.6 67.4 16.4 69 18 C65 18.6 61.6 18.6 58.5 18.2 Z" fill={ORANGE} />
                <path d="M58.5 18.2 C61.6 18.6 65 18.6 68.6 18.2 C65.6 20 61.6 20.4 58.5 19.8 Z" fill={DEEP} />
                {/* The eye: a white ring round a dark pupil with a tiny highlight. */}
                <g className="eye" style={{ transformOrigin: "53.6px 14px" }}>
                  <circle cx="53.6" cy="14" r="2.4" fill={WHITE} />
                  <circle cx="54" cy="14" r="1.35" fill={BLACK} />
                  <circle cx="54.5" cy="13.4" r="0.45" fill={WHITE} />
                </g>
              </g>
              {/* The flipper: a tapered black wing hanging from the shoulder, swinging out when it flaps. */}
              <g className="flipper" style={{ transformOrigin: "44px 30px" }}>
                <path className="hit" onMouseEnter={flapNow} d="M44 29 C39 31 35.6 40 36 50 C36.2 52 37.6 52.2 38.6 50.6 C42 45 45 38 46 32 Z" fill="#14171c" />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
