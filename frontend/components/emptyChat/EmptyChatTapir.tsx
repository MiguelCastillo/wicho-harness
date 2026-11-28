import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A Malayan tapir for the empty chat, a sibling of the penguin, the flamingo and the
// beaver: it stands above "How can I help you?", black in front and pale grey behind,
// its short flexible snout wiggling as it sniffs, an ear flicking now and then, its
// heavy body rising and falling as it breathes slowly, and a blink every few seconds.
// Hover it and it lifts its snout and sniffs hard a few times. Same strip and
// placement as the others, so the message doesn't move.

// The idle sniff: the snout swings a little up and down and sideways.
const sniff = keyframes({
  "0%, 100%": { transform: "rotate(0deg) scaleY(1)" },
  "20%": { transform: "rotate(-9deg) scaleY(0.94)" },
  "40%": { transform: "rotate(4deg) scaleY(1.04)" },
  "60%": { transform: "rotate(-6deg) scaleY(0.96)" },
  "80%": { transform: "rotate(2deg) scaleY(1)" },
});
// The ear flick: a quick tilt and back, then a long rest.
const flick = keyframes({
  "0%, 80%, 100%": { transform: "rotate(0deg)" },
  "86%": { transform: "rotate(-16deg)" },
  "92%": { transform: "rotate(4deg)" },
});
// Slow breathing: the body swells slightly and settles, rooted at the feet.
const breathe = keyframes({
  "0%, 100%": { transform: "scale(1, 1)" },
  "50%": { transform: "scale(1.012, 1.04)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// The hard sniff: the snout lifts high and sniffs three times quickly, then lowers.
const sniffHard = keyframes({
  "0%": { transform: "rotate(0deg) scaleY(1)" },
  "18%": { transform: "rotate(-42deg) scaleY(1)" },
  "28%": { transform: "rotate(-34deg) scaleY(0.9)" },
  "38%": { transform: "rotate(-44deg) scaleY(1.05)" },
  "48%": { transform: "rotate(-34deg) scaleY(0.9)" },
  "58%": { transform: "rotate(-44deg) scaleY(1.05)" },
  "68%": { transform: "rotate(-34deg) scaleY(0.9)" },
  "78%": { transform: "rotate(-40deg) scaleY(1)" },
  "100%": { transform: "rotate(0deg) scaleY(1)" },
});
// While it sniffs the whole head tips up a little too.
const headUp = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "18%, 78%": { transform: "rotate(-8deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const SNIFF_MS = 1500; // the length of the hard-sniff animations above

// A fixed palette, so it reads as a tapir whatever the theme colour is.
const BLACK = "#24262b";
const GREY = "#d3d4d6";
const SHADE = "#b4b6ba";
const WHITE = "#f6f4ef";

// Shapes shared by the drawing and the clip that cuts the pale saddle (96x64 box, ground at y=64).
// A rounded barrel, the back arching highest over the hips, the belly line near y=45.
const BODY = "M10 34 C9 24 16 15 28 15 C38 15 48 17 56 21 C62 25 63 36 60 43 C57 47 50 46 40 46 C26 46 11 45 10 34 Z";
// Slim legs with a knee in front and a hock behind (the far ones are these, moved over).
const REAR_LEG = "M16 38 C13 44 17 49 19 53 L20 58 L20.5 61 L20.5 64 L25.5 64 L25.5 61 L25.5 57 C25.5 53 27 51 29 48 C30 45 30.5 41 30 38 Z";
const FRONT_LEG = "M47 40 L56 40 C56 46 55 49 54.5 52 L55 57 L54.5 61 L55 64 L50 64 L50 61 L50.5 57 L49.5 53 C48 48 47 44 47 40 Z";
// A small split hoof: x0 is the left edge of a 5-unit-wide foot.
const hoof = (x0: number) => `M${x0} 61.5 H${x0 + 5} V64 H${x0 + 2.8} L${x0 + 2.5} 62.8 L${x0 + 2.2} 64 H${x0} Z`;
const FAR_HIND = 7; // how far the far legs sit from the near ones
const FAR_FRONT = 5;

export default function EmptyChatTapir() {
  // Hovering starts the hard sniff; a timer as long as the animation clears the flag, so
  // it finishes even after the pointer has left, can replay, and (with reduced motion,
  // where nothing animates and no animation-end fires) still ends.
  const [sniffing, setSniffing] = useState(false);
  const sniffNow = () => setSniffing(true);
  useEffect(() => {
    if (!sniffing) return;
    const t = setTimeout(() => setSniffing(false), SNIFF_MS);
    return () => clearTimeout(t);
  }, [sniffing]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // CREATURE_HEIGHT tall (the tapir is drawn in a 96x64 box scaled to it); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the tapir's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .body": { animation: `${breathe} 5s ease-in-out infinite`, ...still },
          "& .snout": {
            animation: `${sniff} 3.2s ease-in-out infinite`,
            ...still,
            ...(sniffing && { animation: `${sniffHard} ${SNIFF_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .head": {
            ...(sniffing && { animation: `${headUp} ${SNIFF_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .ear": { animation: `${flick} 6s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none", width: CREATURE_WIDTH, height: CREATURE_HEIGHT }}>
          <defs>
            {/* The pale saddle is cut to the body, so its edge follows the body's outline. */}
            <clipPath id="tapirPaleClip">
              <path d={BODY} />
            </clipPath>
          </defs>
          <g className="body" style={{ transformOrigin: "40px 64px" }}>
            {/* A tiny tail at the rump. */}
            <path d="M11 24 C8 24 7 28 8 31 C9.5 29.5 11 29 12 28.5 Z" fill={SHADE} />
            {/* The far legs, a shade lighter than the near ones. */}
            <path className="hit" onMouseEnter={sniffNow} d={REAR_LEG} transform={`translate(${FAR_HIND} 0)`} fill="#3a3d43" />
            <path className="hit" onMouseEnter={sniffNow} d={FRONT_LEG} transform={`translate(${FAR_FRONT} 0)`} fill="#3a3d43" />
            {/* The barrel body, black first... */}
            <path className="hit" onMouseEnter={sniffNow} d={BODY} fill={BLACK} />
            <path className="hit" onMouseEnter={sniffNow} d={REAR_LEG} fill={BLACK} />
            <path className="hit" onMouseEnter={sniffNow} d={FRONT_LEG} fill={BLACK} />
            {/* ...then the pale saddle: a rounded front edge just behind the shoulders, over the back and down the sides, wrapping to the rump with a black band of hindquarters left below it. */}
            <g clipPath="url(#tapirPaleClip)">
              <path d="M0 0 H46 C50 10 49 24 47 32 C46 40 47 50 44 52 L28 52 C22 50 18 44 12 40 L0 40 Z" fill={GREY} />
            </g>
            {/* Small split hooves. */}
            <path d={`${hoof(20.5)} ${hoof(20.5 + FAR_HIND)} ${hoof(50)} ${hoof(50 + FAR_FRONT)}`} fill="#101114" />
            {/* The head, snout and ear swing together when it sniffs. */}
            <g className="head" style={{ transformOrigin: "56px 26px" }}>
              {/* One long wedge: a thick neck sloping forward and down into a head that hangs below the back. */}
              <path className="hit" onMouseEnter={sniffNow} d="M52 18 C60 19 67 25 75 33 L80 38 L81 47 C78 50 72 49 66 46 C61 44 58 42 55 40 Z" fill={BLACK} />
              {/* The nose tip: a modest overhang with a notch at the nostril and a pale lip. */}
              <g className="snout" style={{ transformOrigin: "79px 40px" }}>
                <path className="hit" onMouseEnter={sniffNow} d="M78 37 C84 37 88.5 42 89 47 C89 49.5 87 50 85.5 49.5 L84.5 47.5 L83 49.8 C81 50.5 79.5 49 79 47 Z" fill={BLACK} />
                <path d="M86 44 C88 45 89.5 47 89 49 C88 50 86.5 50 85.5 49.5 C86.5 48 86.5 46 86 44 Z" fill={GREY} />
                <circle cx="86.5" cy="43.5" r="0.6" fill={BLACK} />
              </g>
              {/* The ear: a small upright oval with a thin white rim, tucked at the top-back of the head. */}
              <g className="ear" style={{ transformOrigin: "60px 23px" }}>
                <ellipse className="hit" onMouseEnter={sniffNow} cx="60" cy="20" rx="2.4" ry="3.6" fill={BLACK} stroke={WHITE} strokeWidth="0.7" />
              </g>
              <g className="eye" style={{ transformOrigin: "71px 37px" }}>
                <circle cx="71" cy="37" r="1.1" fill={WHITE} />
                <circle cx="71.2" cy="37" r="0.7" fill="#0c0d10" />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
