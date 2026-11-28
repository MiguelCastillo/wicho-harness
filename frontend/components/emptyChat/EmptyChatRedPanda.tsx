import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A red panda for the empty chat, a sibling of the penguin, the flamingo and the hedgehog:
// it stands above "How can I help you?" in rust-red fur with a cream face mask, white
// cheeks, pointed white-rimmed ears, dark legs and a big ringed tail held out behind it. The tail sways and curls,
// an ear flicks now and then, it blinks and breathes slowly. Hover it and it stands up
// tall on its hind legs for a moment, then settles back down. Same strip and placement as
// the others, so the message doesn't move.

// The tail sways and curls: it swings about its root and its tip bends a little.
const sway = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(6deg)" },
});
const curl = keyframes({
  "0%, 100%": { transform: "rotate(0deg) scaleX(1)" },
  "50%": { transform: "rotate(-4deg) scaleX(0.94)" },
});
// An ear flick every few seconds.
const flick = keyframes({
  "0%, 86%, 100%": { transform: "rotate(0deg)" },
  "90%": { transform: "rotate(-14deg)" },
  "94%": { transform: "rotate(5deg)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// Slow breathing: the body swells and settles a touch.
const breathe = keyframes({
  "0%, 100%": { transform: "scale(1, 1)" },
  "50%": { transform: "scale(1.02, 1.05)" },
});
// Standing up: the whole animal rocks up about its hind feet, holds, then settles back.
const rise = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "25%, 70%": { transform: "rotate(-18deg)" },
  "88%": { transform: "rotate(1deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const RISE_MS = 1800; // the length of the stand-up animation above

// A fixed palette, so it reads as a red panda whatever the theme colour is.
const RUST = "#c4572a";
const DEEPRUST = "#9c3d1c";
const DARK = "#3a2420";
const CREAM = "#f5e6cf";
const WHITE = "#fbf7ef";
const BLACK = "#1a1214";

export default function EmptyChatRedPanda() {
  // Hovering starts the stand-up; a timer as long as the animation clears the flag, so it
  // finishes even after the pointer has left, can replay, and (with reduced motion, where
  // nothing animates and no animation-end fires) still ends.
  const [standing, setStanding] = useState(false);
  const standNow = () => setStanding(true);
  useEffect(() => {
    if (!standing) return;
    const t = setTimeout(() => setStanding(false), RISE_MS);
    return () => clearTimeout(t);
  }, [standing]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // CREATURE_HEIGHT tall (the panda is drawn in a 96x64 box scaled to it); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the panda's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .rise": {
            ...(standing && { animation: `${rise} ${RISE_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .tail": { animation: `${sway} 4.5s ease-in-out infinite`, ...still },
          "& .tailtip": { animation: `${curl} 3s ease-in-out infinite`, ...still },
          "& .ear": { animation: `${flick} 7s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .chest": { animation: `${breathe} 4s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none", width: CREATURE_WIDTH, height: CREATURE_HEIGHT }}>
          <g transform="translate(4 0)">
            <g className="rise" style={{ transformOrigin: "38px 64px" }}>
              {/* The big tail: a thick rust stroke held out behind from the rump, drooping a little and lifting at the end to a dark tip, with pale buff rings over it (a red panda carries its tail level, not curled over its back like a squirrel). */}
              <g className="tail" style={{ transformOrigin: "26px 40px" }}>
                <g className="tailtip" style={{ transformOrigin: "26px 40px" }}>
                  <path className="hit" onMouseEnter={standNow} d="M26 40 C16 44 8 48 5 43" fill="none" stroke={RUST} strokeWidth="13" strokeLinecap="round" />
                  <path className="hit" onMouseEnter={standNow} d="M5 43 C3.5 39 4 35 6 32" fill="none" stroke={RUST} strokeWidth="10" strokeLinecap="round" />
                  <path d="M26 40 C16 44 8 48 5 43" fill="none" stroke={CREAM} strokeOpacity="0.45" strokeWidth="13" strokeDasharray="3 5" />
                  <path d="M5 43 C3.5 39 4 35 6 32" fill="none" stroke={CREAM} strokeOpacity="0.45" strokeWidth="10" strokeDasharray="2.4 4" />
                  <circle cx="6" cy="32" r="4.6" fill={DARK} />
                </g>
              </g>
              {/* The far legs, darker, behind the body, each ending in a small paw. */}
              <path d="M44 48 L51 48 L50 62 L44 62 Z" fill={BLACK} />
              <ellipse cx="47" cy="62.6" rx="5.2" ry="2.4" fill={BLACK} />
              <path d="M64 48 L70 48 L69.5 62 L64 62 Z" fill={BLACK} />
              <ellipse cx="67" cy="62.6" rx="5" ry="2.4" fill={BLACK} />
              {/* The body: a round rust back with a dark belly, breathing slowly. */}
              <g className="chest" style={{ transformOrigin: "44px 54px" }}>
                <ellipse className="hit" onMouseEnter={standNow} cx="44" cy="40" rx="23" ry="14" fill={RUST} />
                <path d="M23 45 C28 59 60 59 65 45 C60 51 52 53.4 44 53.4 C36 53.4 28 51 23 45 Z" fill={DARK} />
                <path d="M30 32 C34 29 38 29 41 31 M40 28 C44 26 49 26 52 28 M50 34 C54 32 58 32 60 34" fill="none" stroke={DEEPRUST} strokeWidth="1" strokeLinecap="round" />
              </g>
              {/* The near legs: a rounded thigh, a lower leg and a small rounded paw with toe lines. */}
              <ellipse className="hit" onMouseEnter={standNow} cx="34" cy="48" rx="8.5" ry="8.5" fill={DARK} />
              <path className="hit" onMouseEnter={standNow} d="M29.5 52 C29 56 30 59 30.5 62 L39.5 62 C39.5 59 39 56 38.5 52 Z" fill={DARK} />
              <ellipse className="hit" onMouseEnter={standNow} cx="35" cy="62.5" rx="6.4" ry="2.5" fill={DARK} />
              <path d="M32.5 61.4 L32.2 63.6 M35.2 61.2 L35.2 63.8 M38 61.4 L38.3 63.6" fill="none" stroke="#6b4a40" strokeWidth="0.8" strokeLinecap="round" />
              <ellipse className="hit" onMouseEnter={standNow} cx="58" cy="48" rx="7.5" ry="8" fill={DARK} />
              <path className="hit" onMouseEnter={standNow} d="M54 52 C53.6 56 54.4 59 54.6 62 L62.4 62 C62.4 59 62 56 62 52 Z" fill={DARK} />
              <ellipse className="hit" onMouseEnter={standNow} cx="58.6" cy="62.5" rx="6" ry="2.5" fill={DARK} />
              <path d="M56.2 61.4 L56 63.6 M58.7 61.2 L58.7 63.8 M61.2 61.4 L61.4 63.6" fill="none" stroke="#6b4a40" strokeWidth="0.8" strokeLinecap="round" />
              {/* The head: rust, big upright white-rimmed ears with rounded points (not round bear ears), white cheeks and brows, a short pointed snout with a black nose. */}
              <g className="ear" style={{ transformOrigin: "64px 24px" }}>
                <path className="hit" onMouseEnter={standNow} d="M59 24 C59.5 19 61 15 63.5 13 C66.5 14 69 18 69.5 23 Z" fill={WHITE} />
                <path d="M60.8 23 C61.2 19.5 62.4 16.5 63.8 15.2 C65.6 16.4 67.2 19.2 67.6 22.6 Z" fill={DEEPRUST} />
              </g>
              <g className="ear" style={{ transformOrigin: "79px 24px" }}>
                <path className="hit" onMouseEnter={standNow} d="M74.5 23 C75.5 18.5 77.5 15 80.5 13.6 C82.5 16 83.6 19.5 83.4 23.5 Z" fill={WHITE} />
                <path d="M76.3 22.4 C77 19.4 78.5 16.8 80.4 15.8 C81.6 17.8 82.2 20 82 22.6 Z" fill={DEEPRUST} />
              </g>
              <ellipse className="hit" onMouseEnter={standNow} cx="72" cy="29" rx="12.5" ry="10.5" fill={RUST} />
              <path className="hit" onMouseEnter={standNow} d="M76 28 C82 27 87 30 89.4 32 C89.6 36 86 39.4 80 39.4 C76 39.4 74 36 74 32 Z" fill={CREAM} />
              <path d="M60 33 C60 38 65 41.5 72 41 C77 40.6 78 38 78 35 C74 37 66 36.6 60 33 Z M61 37 L58.6 38.6 L63 38.6 Z M66 40 L65 42.4 L69 41.2 Z" fill={WHITE} />
              <ellipse cx="75" cy="23.8" rx="3.4" ry="1.4" transform="rotate(-12 75 23.8)" fill={WHITE} />
              <path d="M76.4 31 C77.4 34 78.2 36 78.6 38" fill="none" stroke={DEEPRUST} strokeWidth="1.5" strokeLinecap="round" />
              <ellipse cx="89" cy="32" rx="2.3" ry="1.8" fill={BLACK} />
              <path d="M85 37 C83 38.4 81 38.2 80 37.2" fill="none" stroke={DEEPRUST} strokeWidth="0.9" strokeLinecap="round" />
              <g className="eye" style={{ transformOrigin: "77px 28px" }}>
                <circle cx="77" cy="28" r="1.9" fill={BLACK} />
                <circle cx="77.6" cy="27.4" r="0.6" fill={WHITE} />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
