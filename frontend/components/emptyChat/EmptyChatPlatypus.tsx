import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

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
  "0%, 100%": { transform: "rotate(-10deg)" },
  "50%": { transform: "rotate(10deg)" },
});
const paddleB = keyframes({
  "0%, 100%": { transform: "rotate(10deg)" },
  "50%": { transform: "rotate(-10deg)" },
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
  "20%": { transform: "rotate(12deg)" },
  "30%": { transform: "rotate(8deg)" },
  "40%": { transform: "rotate(14deg)" },
  "50%": { transform: "rotate(8deg)" },
  "60%": { transform: "rotate(14deg)" },
  "70%": { transform: "rotate(10deg)" },
  "88%": { transform: "rotate(-4deg)" },
  "100%": { transform: "rotate(0deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const DIVE_MS = 1600; // the length of the dive animation above

// A fixed palette, so it reads as a platypus whatever the theme colour is.
const FUR = "#6b4a2e"; // dark brown back and head
const FUR_DARK = "#4a3322"; // tail, feet, fur strokes
const FUR_LIGHT = "#85603e"; // lighter fur strokes on the back
const TAIL = "#5a3d26"; // the furry tail, a shade darker than the body
const BELLY = "#c9a06a"; // golden-tan underside and chin
const PALE = "#e3cba0"; // the small pale spot under the eye
const BILL = "#434a54"; // dark slate bill
const BILL_SHEEN = "#6a717b";
const BILL_LOWER = "#5a616b"; // the lower half of the bill, a little lighter
const BILL_DARK = "#23272d";
const FOOT = "#4a3322";
const CLAW = "#1f1610";
const EYE = "#14100c";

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
        // CREATURE_HEIGHT tall (the platypus is drawn in a 96x64 box scaled to it); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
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
        <svg viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none", width: CREATURE_WIDTH, height: CREATURE_HEIGHT }}>
          {/* A few water ripples at the water line. */}
          <path d="M4 63 L18 63 M74 63 L90 63 M78 59.6 L88 59.6 M8 60 L14 60" stroke="#8fb3c4" strokeWidth="0.8" strokeLinecap="round" opacity="0.7" />
          {/* The far front foot, behind the chest, still. */}
          <path transform="translate(-6 0)" d="M52 53 L58 52 C63 53 67 55 69 58 L67.6 60 L65.4 58.8 L65.6 60.8 L62.6 59.6 L61.4 61 L58.6 59 C54 58 52 56 52 53 Z" fill="#33231a" />
          <g transform="translate(-5 0)">
          <g className="bob" style={{ transformOrigin: "48px 64px" }}>
            {/* The tail: a broad flat paddle covered in fur (no scales, unlike a beaver's), trailing low behind, hinged at the body. */}
            <g className="tail" style={{ transformOrigin: "16px 53px" }}>
              <path className="hit" onMouseEnter={diveNow} d="M17 47.6 C12 47.4 7 50.4 5.6 55 C5 58 7.4 60 11 60 C14 60 17 58.8 20 56.4 Z" fill={TAIL} />
              <path d="M10 51.8 C12 51.2 13.6 51.2 15.6 51.6 M8 55.4 C10.6 54.8 13 54.8 15.4 55.2 M9 58 C11.4 57.6 13.6 57.6 16 58" stroke={FUR_LIGHT} strokeWidth="0.7" fill="none" strokeLinecap="round" opacity="0.7" />
            </g>
            {/* The body: long, low and flat like an otter's, a gentle curve over the back that runs straight on into the head, with a golden-tan belly. */}
            <path className="hit" onMouseEnter={diveNow} d="M12 54 C12 47 20 42 32 41 C44 40 56 41.6 63 45 C67 47 69 50 68.4 54 C67.6 58 62 60.6 52 60.8 L28 60.6 C18 60.2 12 58 12 54 Z" fill={FUR} />
            <path d="M15 56 C22 59.4 34 60.8 46 60.8 C56 60.8 64 59 68 55 C64 57.4 56 58.4 46 58.4 C34 58.4 22 57.8 15 56 Z" fill={BELLY} />
            {/* Soft fur strokes over the back and flank. */}
            <path d="M20 48 C22 47 24 46.8 26 47.2 M30 44 C32 43.4 34 43.2 36 43.4 M42 42.6 C44 42.4 46 42.6 48 43 M54 44 C56 44.4 58 45.2 59.6 46.2 M26 53 C28 52.4 30 52.4 32 52.8 M38 49.6 C40 49 42 49 44 49.4 M46 54.4 C48 54 50 54 51.6 54.6 M16 52 C18 51.6 20 51.6 21.6 52.2" stroke={FUR_LIGHT} strokeWidth="0.9" fill="none" strokeLinecap="round" />
            {/* The hind foot behind, a webbed paddle with fanned toes and small claws, swinging. */}
            <g className="footB" style={{ transformOrigin: "34px 54px" }}>
              {/* Drawn 2.5 up so that, swinging, the claws stay inside the strip. */}
              <g transform="translate(0 -2.5)">
              <path className="hit" onMouseEnter={diveNow} d="M38 53 L32 52.4 C27 53 22 55.6 20 58.6 L21.6 60.6 L23.6 59.4 L24 61.2 L27 60 L28 61.4 L30.6 59.6 L33 60.4 C36 58.6 38.6 56 38 53 Z" fill={FOOT} />
              <path d="M31 55 L22 59.4 M31.4 56 L25.4 60 M32 56.6 L29 60 M33 57 L32 59.8" stroke={FUR} strokeWidth="0.5" strokeLinecap="round" opacity="0.8" />
              <path d="M20 58.6 L19.2 59.6 M21.6 60.6 L21 61.6 M24 61.2 L23.8 62.2 M28 61.4 L28.2 62.4 M31 60.2 L31.4 61.2" stroke={CLAW} strokeWidth="0.8" strokeLinecap="round" />
                          </g>
            </g>
            {/* The near front leg: short and sprawled out to the side, dark like the feet, with the webbed foot splayed out in front of the chest. */}
            <g transform="translate(-6 0)">
            <path className="hit" onMouseEnter={diveNow} d="M57 48 C60 47 65 48 66 50 L66 53 L58 54 C56.6 52.4 56.4 50 57 48 Z" fill={FUR_DARK} />
            <path d="M59 50 L60 52 M62 49.6 L62.4 52 M64.4 50.4 L64.4 52.4" stroke={FUR} strokeWidth="0.6" strokeLinecap="round" />
            <g className="footA" style={{ transformOrigin: "62px 54px" }}>
              {/* Drawn 2.5 up so that, swinging, the claws stay inside the strip. */}
              <g transform="translate(0 -2.5)">
              <path className="hit" onMouseEnter={diveNow} d="M58 53 L65 52.4 C71 53.4 76 56 78 59 L76.4 61 L74.4 59.8 L74.6 61.6 L71.6 60.4 L70.6 61.8 L68 60 L65 61 C61 59.6 58 57 58 53 Z" fill={FOOT} />
              <path d="M62 55 L77 59.4 M62 56 L73.6 60.6 M62.4 56.6 L70.4 60.8 M62.6 57.4 L66.6 60.4" stroke={FUR} strokeWidth="0.5" strokeLinecap="round" opacity="0.8" />
              <path d="M78 59 L79 59.8 M76.4 61 L77 62 M74.6 61.6 L74.8 62.6 M70.6 61.8 L70.6 62.8 M65 61 L64.6 62" stroke={CLAW} strokeWidth="0.8" strokeLinecap="round" />
                          </g>
            </g>
            </g>
            {/* The head and bill swing together about the base of the neck when it dives. The head is small and low, level with the back, so body and head read as one streamlined shape. */}
            <g className="head" style={{ transformOrigin: "63px 50px" }}>
              <path className="hit" onMouseEnter={diveNow} d="M58 44.6 C62 42.6 70 42.6 74 45.4 C76.6 47.4 77 51.4 75.6 54 C73.6 57 68 58.4 62 57.6 C58 56.8 56 48 58 44.6 Z" fill={FUR} />
              <path d="M61 43.6 C63 43 65 42.8 67 43" stroke={FUR_LIGHT} strokeWidth="0.8" fill="none" strokeLinecap="round" />
              {/* The golden-tan chin. */}
              <path d="M59.6 53.6 C63 56 70 56.4 76 53.6 C75.6 56.6 72 58.4 67 58.4 C62.4 58.4 59.8 56.4 59.6 54.6 Z" fill={BELLY} />
              {/* The long, thin duck bill: flat, a little wider toward the rounded tip, an upper half over a lighter lower half, the nostrils on top near the tip, and a soft fold where it meets the fur. */}
              <path d="M75 53.2 C81 53.6 88 53.4 93 52.6 C91 54.6 85 55.8 79 55.6 C76.8 55.6 75.4 54.8 75 53.2 Z" fill={BILL_LOWER} />
              <path className="hit" onMouseEnter={diveNow} d="M74 46.4 C80 46 87 46.6 92.6 48 C95.6 48.8 96.2 51.6 93.8 52.6 C88 53.6 80 53.8 74 53.6 Z" fill={BILL} />
              <path d="M75.4 53.6 C81 54 87 53.8 93 52.6" stroke={BILL_DARK} strokeWidth="0.5" fill="none" strokeLinecap="round" />
              <path d="M77 47.2 C82 46.8 87 47.2 91.6 48.4" stroke={BILL_SHEEN} strokeWidth="0.8" fill="none" strokeLinecap="round" />
              <ellipse cx="89" cy="48" rx="0.8" ry="0.45" fill={BILL_DARK} />
              <path d="M76 46.6 C77 49 77 52 76 54.4" stroke={BILL_DARK} strokeWidth="0.6" fill="none" strokeLinecap="round" opacity="0.6" />
              {/* A small dark eye set high on the head, with a pale spot under it. */}
              <ellipse cx="71.6" cy="49.4" rx="1.2" ry="0.6" fill={PALE} />
              <g className="eye" style={{ transformOrigin: "70.6px 47px" }}>
                <circle cx="70.6" cy="47" r="1.1" fill={EYE} />
                <circle cx="71" cy="46.6" r="0.35" fill="#f6f1ea" />
              </g>
            </g>
          </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
