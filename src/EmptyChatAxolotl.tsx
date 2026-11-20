import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// An axolotl for the empty chat, a sibling of the penguin, the flamingo and the others:
// a pale pink salamander lies low above "How can I help you?", its long tail swaying
// slowly, its feathery gills fluttering, blinking now and then and bobbing a little.
// Hover it and the gills flare out wide while it wiggles. Same strip and placement as
// the others, so the message doesn't move.

// The tail sways from its root.
const sway = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(6deg)" },
});
// The gills flutter: a small rock about where they join the head.
const flutter = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(7deg)" },
});
// A slow blink.
const blink = keyframes({
  "0%, 90%, 100%": { transform: "scaleY(1)" },
  "94%": { transform: "scaleY(0.1)" },
});
// A small body bob.
const bob = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "50%": { transform: "translateY(-1.2px)" },
});
// The flare: the gills spread wide and shake, then settle.
const flare = keyframes({
  "0%, 100%": { transform: "rotate(0deg) scale(1)" },
  "15%": { transform: "rotate(-14deg) scale(1.3)" },
  "30%": { transform: "rotate(10deg) scale(1.35)" },
  "45%": { transform: "rotate(-12deg) scale(1.3)" },
  "60%": { transform: "rotate(8deg) scale(1.3)" },
  "80%": { transform: "rotate(0deg) scale(1.15)" },
});
// The wiggle: the whole body shimmies side to side about its feet.
const wiggle = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "15%": { transform: "rotate(-4deg)" },
  "30%": { transform: "rotate(4deg)" },
  "45%": { transform: "rotate(-3.5deg)" },
  "60%": { transform: "rotate(3deg)" },
  "80%": { transform: "rotate(-1deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const WIGGLE_MS = 1200; // the length of the flare and wiggle animations above

// A fixed palette, so it reads as an axolotl whatever the theme colour is.
const PINK = "#f6c6d0";
const BELLY = "#fbe3e8";
const FRILL = "#e2506a";
const FRILL_DEEP = "#c93a56";
const DARK = "#4a2a33";

// One feathery gill: a curved stalk with fine filaments along it on both sides, sweeping
// up and back from the origin at (0, 0). `angle` leans it back from straight up.
function Gill({ angle, len, hover, color = FRILL, stalk = FRILL_DEEP }: { angle: number; len: number; hover: () => void; color?: string; stalk?: string }) {
  const filaments: string[] = [];
  for (let i = 0; i < 7; i++) {
    const t = 0.26 + i * 0.12;
    const y = -len * t;
    const w = 5.4 * (1 - 0.5 * t);
    filaments.push(`M0 ${y.toFixed(1)} L${(-w).toFixed(1)} ${(y - 2.6).toFixed(1)} M0 ${y.toFixed(1)} L${w.toFixed(1)} ${(y - 2.6).toFixed(1)}`);
  }
  return (
    <g transform={`rotate(${angle})`}>
      <path d={filaments.join(" ")} stroke={color} strokeWidth="1.5" strokeLinecap="round" fill="none" />
      <path className="hit" onMouseEnter={hover} d={`M0 0 Q-1.6 ${-len / 2} 0 ${-len}`} stroke={stalk} strokeWidth="2.4" strokeLinecap="round" fill="none" />
      <circle cx="0" cy={-len - 0.6} r="1.5" fill={color} />
    </g>
  );
}

export default function EmptyChatAxolotl() {
  // Hovering starts a flare and wiggle; a timer as long as the animation clears the flag,
  // so it finishes even after the pointer has left, can replay, and (with reduced motion,
  // where nothing animates and no animation-end fires) still ends.
  const [flaring, setFlaring] = useState(false);
  const flareNow = () => setFlaring(true);
  useEffect(() => {
    if (!flaring) return;
    const t = setTimeout(() => setFlaring(false), WIGGLE_MS);
    return () => clearTimeout(t);
  }, [flaring]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the axolotl is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the axolotl's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .bob": { animation: `${bob} 3.2s ease-in-out infinite`, ...still },
          "& .wiggler": {
            ...(flaring && { animation: `${wiggle} ${WIGGLE_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .tail": { animation: `${sway} 3.6s ease-in-out infinite`, ...still },
          "& .gills": { animation: `${flutter} 1.6s ease-in-out infinite`, ...still },
          "& .gills2": { animation: `${flutter} 1.6s ease-in-out -0.5s infinite`, ...still },
          "& .gills.flare, & .gills2.flare": {
            animation: `${flare} ${WIGGLE_MS}ms ease-in-out`,
            "@media (prefers-reduced-motion: reduce)": { animation: "none" },
          },
          "& .eye": { animation: `${blink} 6s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <g transform="translate(4 0)">
            <g className="wiggler" style={{ transformOrigin: "44px 64px" }}>
              <g className="bob">
                {/* The tail: a big flat fin, swaying from where it joins the body. */}
                <g className="tail" style={{ transformOrigin: "30px 50px" }}>
                  <path
                    className="hit"
                    onMouseEnter={flareNow}
                    d="M31 42 C22 34 9 34 3 45 C1 52 5 58 12 60.4 C20 62.6 28 60 31 56 Z"
                    fill={PINK}
                  />
                  <path d="M29 47 C22 42 12 42 7 49" stroke={BELLY} strokeWidth="1.5" strokeLinecap="round" fill="none" />
                  <path d="M28 52 C21 52 13 53 8 56" stroke={FRILL} strokeOpacity="0.35" strokeWidth="1" strokeLinecap="round" fill="none" />
                </g>
                {/* The back gills, behind the head: the far set, a shade deeper. */}
                <g transform="translate(58 42)">
                  <g className={flaring ? "gills2 flare" : "gills2"} style={{ transformOrigin: "0px 0px" }}>
                    <Gill angle={-70} len={17} hover={flareNow} color={FRILL_DEEP} stalk="#a82c45" />
                    <Gill angle={-40} len={19} hover={flareNow} color={FRILL_DEEP} stalk="#a82c45" />
                  </g>
                </g>
                {/* Four small splayed legs with tiny toes: two behind, two in front. */}
                <g stroke={PINK} strokeWidth="4" strokeLinecap="round" fill="none">
                  <path d="M32 58 L26 62.4" />
                  <path d="M43 59 L42 62.4" />
                  <path d="M58 59 L60 62.4" />
                  <path d="M68 58 L74 62.4" />
                </g>
                <g fill={PINK}>
                  {[24.4, 26.2, 28, 40.6, 42.4, 44.2, 58.4, 60.2, 62, 72, 73.8, 75.6].map((x) => (
                    <circle key={x} cx={x} cy="63.2" r="0.95" />
                  ))}
                </g>
                {/* The body: a long low oval with a paler belly and a soft back ridge. */}
                <ellipse className="hit" onMouseEnter={flareNow} cx="46" cy="50" rx="24" ry="11" fill={PINK} />
                <path d="M24 55 C34 63 58 63 68 55 C58 60.4 34 60.4 24 55 Z" fill={BELLY} />
                <path d="M26 44 C36 39 52 39 62 43" stroke={BELLY} strokeWidth="1.4" strokeLinecap="round" fill="none" opacity="0.8" />
                {/* The head: a wide, flat rounded oval, with a big smile, a rosy cheek and the eye. */}
                <ellipse className="hit" onMouseEnter={flareNow} cx="69" cy="48" rx="16" ry="10.5" fill={PINK} />
                <path d="M71 54 C77 59.4 83.4 57.6 85 51.6" stroke={DARK} strokeWidth="1.4" strokeLinecap="round" fill="none" />
                <ellipse cx="69.6" cy="53" rx="3" ry="1.8" fill="#f09aae" opacity="0.7" />
                <g className="eye" style={{ transformOrigin: "76px 44px" }}>
                  <circle cx="76" cy="44" r="2" fill={DARK} />
                  <circle cx="76.6" cy="43.4" r="0.6" fill="#ffffff" />
                </g>
                {/* The front gills: three clear plumes fanning up and back from behind the head. */}
                <g transform="translate(61 40)">
                  <g className={flaring ? "gills flare" : "gills"} style={{ transformOrigin: "0px 0px" }}>
                    <Gill angle={-58} len={19} hover={flareNow} />
                    <Gill angle={-30} len={23} hover={flareNow} />
                    <Gill angle={-3} len={19} hover={flareNow} />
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
