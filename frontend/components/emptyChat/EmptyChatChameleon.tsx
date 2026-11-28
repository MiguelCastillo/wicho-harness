import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A chameleon for the empty chat, a sibling of the axolotl, the penguin and the others:
// a green chameleon clasps a short branch above "How can I help you?" with split feet,
// a casque on its head, its turret eye swivelling to look around, its coiled tail
// slowly uncurling and curling, and the whole
// animal swaying a little. Hover it and its skin turns orange and then back to green.
// Same strip and placement as the others, so the message doesn't move.

// A slight sway on the branch, about where the feet grip.
const sway = keyframes({
  "0%, 100%": { transform: "rotate(-1.4deg)" },
  "50%": { transform: "rotate(1.4deg)" },
});
// The tail uncurls a little and curls up again, from where it joins the body.
const uncurl = keyframes({
  "0%, 100%": { transform: "rotate(0deg) scale(1)" },
  "50%": { transform: "rotate(10deg) scale(1.1, 0.96)" },
});
// The eye swivels: the pupil looks forward, back, up and forward again.
const look = keyframes({
  "0%, 100%": { transform: "translate(0px, 0px)" },
  "20%": { transform: "translate(1.6px, 0.4px)" },
  "45%": { transform: "translate(-1.8px, 0px)" },
  "70%": { transform: "translate(-0.4px, -1.4px)" },
  "85%": { transform: "translate(1px, 0.6px)" },
});
// The skin colour shift: green to orange and back.
const shift = keyframes({
  "0%, 100%": { fill: "#5fae4e" },
  "35%, 65%": { fill: "#f08a2c" },
});
// The same shift for shapes drawn as lines (the tail and the legs).
const shiftLine = keyframes({
  "0%, 100%": { stroke: "#5fae4e" },
  "35%, 65%": { stroke: "#f08a2c" },
});
// The belly and crest follow in a lighter shade.
const shiftLight = keyframes({
  "0%, 100%": { fill: "#8ccf72" },
  "35%, 65%": { fill: "#f7b05a" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const SHIFT_MS = 2400; // the length of the colour shift above

// A fixed palette, so it reads as a chameleon whatever the theme colour is.
const GREEN = "#5fae4e";
const LIGHT = "#8ccf72";
const DEEP = "#3f8a3a";
const BRANCH = "#7a5230";
const BRANCH_DARK = "#5c3b20";
const DARK = "#243a22";
const EYE = "#f4e9b0";

export default function EmptyChatChameleon() {
  // Hovering starts the colour shift; a timer as long as the animation clears the flag,
  // so it finishes even after the pointer has left, can replay, and (with reduced motion,
  // where nothing animates and no animation-end fires) still ends.
  const [shifting, setShifting] = useState(false);
  const shiftNow = () => setShifting(true);
  useEffect(() => {
    if (!shifting) return;
    const t = setTimeout(() => setShifting(false), SHIFT_MS);
    return () => clearTimeout(t);
  }, [shifting]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // CREATURE_HEIGHT tall (see creatureSize.ts); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the chameleon's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .sway": { animation: `${sway} 4.4s ease-in-out infinite`, ...still },
          "& .tail": { animation: `${uncurl} 5s ease-in-out infinite`, ...still },
          "& .pupil": { animation: `${look} 7s ease-in-out infinite`, ...still },
          ...(shifting && {
            "& .skin": { animation: `${shift} ${SHIFT_MS}ms ease-in-out`, ...still },
            "& .skinLine": { animation: `${shiftLine} ${SHIFT_MS}ms ease-in-out`, ...still },
            "& .skinLight": { animation: `${shiftLight} ${SHIFT_MS}ms ease-in-out`, ...still },
          }),
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ width: CREATURE_WIDTH, height: CREATURE_HEIGHT, display: "block", overflow: "visible", pointerEvents: "none" }}>
          {/* The branch: drawn under the animal, with a small twig. */}
          <path d="M14 61 L82 61" stroke={BRANCH} strokeWidth="4" strokeLinecap="round" fill="none" />
          <path d="M70 59.5 L76 55" stroke={BRANCH_DARK} strokeWidth="1.6" strokeLinecap="round" fill="none" />
          <g className="sway" style={{ transformOrigin: "48px 60px" }}>
            {/* The curled tail at the back: it runs back from the rump and rolls down into a
                tight spiral, which uncurls and curls. */}
            <g className="tail" style={{ transformOrigin: "31px 41px" }}>
              <path
                className="hit skinLine"
                onMouseEnter={shiftNow}
                d="M31 40 C22 39.5 13.5 44 13.5 50.5 C13.5 55.5 18 58 22 56.4 C25.4 55 25.2 50.2 22 49.8 C19.6 49.5 18.8 52.4 20.6 53.3"
                stroke={GREEN}
                strokeWidth="3.2"
                strokeLinecap="round"
                fill="none"
              />
            </g>
            {/* The far legs, darker, behind the body: bent at the elbow, with toes that wrap round the branch. */}
            <g stroke={DEEP} strokeWidth="3" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <path d="M41 49 L38 53.5 L40 58" />
              <path d="M53 48 L57 53 L55.5 58" />
            </g>
            <g stroke={DARK} strokeOpacity="0.6" strokeWidth="1.6" strokeLinecap="round" fill="none">
              <path d="M40 58 C38 58.6 37.6 60.4 38.4 62 M40 58 C42 58.6 42.4 60.4 41.6 62" />
              <path d="M55.5 58 C53.5 58.6 53.1 60.4 53.9 62 M55.5 58 C57.5 58.6 57.9 60.4 57.1 62" />
            </g>
            {/* The body: a small deep oval, with a lighter belly. */}
            <ellipse className="hit skin" onMouseEnter={shiftNow} cx="45" cy="41" rx="16" ry="11" fill={GREEN} />
            <path className="skinLight" d="M31 45 C38 54 54 54 60 45 C54 50 38 50 31 45 Z" fill={LIGHT} />
            {/* The back ridge: a row of small points along the top. */}
            <path d="M32 33 L34 29 L37 32 L40 28 L43 31 L46 27.5 L49 30.5 L52 28 L55 31.5 L57 30" stroke={DEEP} strokeWidth="1.6" strokeLinejoin="round" strokeLinecap="round" fill="none" />
            {/* Little spots. */}
            <g fill={LIGHT} opacity="0.9">
              <circle cx="38" cy="38" r="1.7" />
              <circle cx="46" cy="36" r="1.9" />
              <circle cx="53" cy="39" r="1.6" />
              <circle cx="43" cy="43" r="1.4" />
            </g>
            {/* The near legs, bent at the elbow, each foot split into two toe bundles that
                clasp the branch from either side, as a chameleon's do. */}
            <g stroke={GREEN} strokeWidth="3.4" strokeLinecap="round" strokeLinejoin="round" fill="none">
              <path className="skinLine" d="M36 49 L32 53.5 L34 58" />
              <path className="skinLine" d="M58 48 L62 53 L60 58" />
            </g>
            <g stroke={DEEP} strokeWidth="1.8" strokeLinecap="round" fill="none">
              <path d="M34 58 C31.6 58.6 31 60.6 32 62.4 M34 58 C36.4 58.6 37 60.6 36 62.4" />
              <path d="M60 58 C57.6 58.6 57 60.6 58 62.4 M60 58 C62.4 58.6 63 60.6 62 62.4" />
            </g>
            {/* The head: a wedge facing right, with a casque crest rising at the back. */}
            <path
              className="hit skin"
              onMouseEnter={shiftNow}
              d="M54 38 C54 31 59 29 65 29 C71 29 77 32 79 37 C80 41 74 44 66 44 C59 44 54 43 54 38 Z"
              fill={GREEN}
            />
            <path className="hit skinLight" onMouseEnter={shiftNow} d="M54 36 L55.5 25 L66 30 C61 29 57 31 54 36 Z" fill={LIGHT} />
            <path d="M55.5 25 L66 30" stroke={DEEP} strokeWidth="1.2" strokeLinecap="round" fill="none" />
            {/* The mouth, a long line with a small smile. */}
            <path d="M79 38.5 C75 41.6 70 42.2 65 41" stroke={DARK} strokeWidth="1.2" strokeLinecap="round" fill="none" />
            {/* The turret eye: a scaly cone of skin, ringed, with a small opening and pupil
                at its tip that swivels around. */}
            <circle className="hit" onMouseEnter={shiftNow} cx="67" cy="35.5" r="5" fill={DEEP} />
            <circle className="skin" cx="67" cy="35.5" r="3.6" fill={GREEN} />
            <g className="pupil">
              <circle cx="67" cy="35.5" r="2" fill={EYE} />
              <circle cx="67" cy="35.5" r="1.1" fill={DARK} />
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
