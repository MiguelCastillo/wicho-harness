import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "./creatureSize";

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
              {/* The feet: two orange paddles pointing forward, one lifting while the other is down. */}
              <g className="footA">
                <path className="hit" onMouseEnter={flapNow} d="M40 62 C46 60.5 52 62 54 63.4 C54 64 52 64 40 64 Z" fill={ORANGE} />
              </g>
              <g className="footB">
                <path className="hit" onMouseEnter={flapNow} d="M50 62 C56 60.5 62 62 64 63.4 C64 64 62 64 50 64 Z" fill={DEEP} />
              </g>
              {/* A short stubby tail at the back. */}
              <path d="M32 54 C28 57 28 60 31 61.5 C36 61.5 40 60 41 57 Z" fill={BLACK} />
              {/* The body: an upright torpedo, narrow at the shoulders and widest low down, with a
                  black back and a white belly on the front. */}
              <path className="hit" onMouseEnter={flapNow} d="M47 16 C55 16 59.5 24 61.5 34 C63.5 45 61.5 60 47 60 C32.5 60 30.5 45 32.5 34 C34.5 24 39 16 47 16 Z" fill={BLACK} />
              <path d="M52.5 19.5 C61 23 64 42 58 55.5 C54 60 46 60 42 57 C48 52 50 36 52.5 19.5 Z" fill={WHITE} />
              {/* The head swings together with the beak when it lifts. */}
              <g className="head" style={{ transformOrigin: "50px 26px" }}>
                <circle className="hit" onMouseEnter={flapNow} cx="51" cy="16" r="10" fill={BLACK} />
                {/* A pale cheek patch, the beak (orange, with a darker underside), and the eye. */}
                <path d="M54 19 C58 18.4 60 21 59 24 C56 24.6 53 22.6 54 19 Z" fill={WHITE} />
                <path d="M59 14.2 C65 14.6 69.5 17.4 70.5 19.4 C66 20.4 62 20.4 59 20 Z" fill={ORANGE} />
                <path d="M59 19.6 C63 20.2 67 20 70.3 19.5 C67 21.8 62.4 22 59 21 Z" fill={DEEP} />
                <g className="eye" style={{ transformOrigin: "55px 14px" }}>
                  <circle cx="55" cy="14" r="1.9" fill={WHITE} />
                  <circle cx="55.5" cy="14" r="1" fill={BLACK} />
                </g>
              </g>
              {/* The flipper: a small black wing hanging from the shoulder, swinging out when it flaps. */}
              <g className="flipper" style={{ transformOrigin: "42px 28px" }}>
                <path className="hit" onMouseEnter={flapNow} d="M43 27 C37 30 33 40 34 49 C37 48 42 42 45 33 Z" fill="#14171c" />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
