import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A chameleon for the empty chat, a sibling of the axolotl, the penguin and the others:
// a green chameleon grips a short branch above "How can I help you?", its big cone eye
// swivelling to look around, its curled tail slowly uncurling and curling, and the whole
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
        // 4rem tall (the chameleon is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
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
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          {/* The branch: drawn under the animal, with a small twig. */}
          <path d="M14 61 L82 61" stroke={BRANCH} strokeWidth="4" strokeLinecap="round" fill="none" />
          <path d="M70 59.5 L76 55" stroke={BRANCH_DARK} strokeWidth="1.6" strokeLinecap="round" fill="none" />
          <g className="sway" style={{ transformOrigin: "48px 60px" }}>
            {/* The curled tail at the back: a spiral that uncurls and curls. */}
            <g className="tail" style={{ transformOrigin: "33px 44px" }}>
              <path
                className="hit skinLine"
                onMouseEnter={shiftNow}
                d="M34 43 C27 47 22 53 26 57 C30 59 33 55 30 52.5 C28 51 25.5 53 27 54.5"
                stroke={GREEN}
                strokeWidth="3.2"
                strokeLinecap="round"
                fill="none"
              />
            </g>
            {/* The far legs, darker, behind the body. */}
            <g stroke={DEEP} strokeWidth="3" strokeLinecap="round" fill="none">
              <path d="M40 48 L38 58" />
              <path d="M54 48 L56 58" />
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
            {/* The near legs, gripping the branch with toes either side. */}
            <g stroke={GREEN} strokeWidth="3.4" strokeLinecap="round" fill="none">
              <path className="skinLine" d="M36 49 L34 58" />
              <path className="skinLine" d="M58 48 L60 58" />
            </g>
            <g stroke={DEEP} strokeWidth="1.8" strokeLinecap="round" fill="none">
              <path d="M34 58 L30 58.6 M34 58 L38 58.6" />
              <path d="M60 58 L56 58.6 M60 58 L64 58.6" />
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
            {/* The big cone eye: a bulging ring with a pupil that swivels. */}
            <circle className="hit" onMouseEnter={shiftNow} cx="67" cy="35.5" r="5" fill={DEEP} />
            <circle cx="67" cy="35.5" r="3.6" fill={EYE} />
            <g className="pupil">
              <circle cx="67" cy="35.5" r="1.8" fill={DARK} />
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
