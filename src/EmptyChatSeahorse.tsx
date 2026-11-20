import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A seahorse for the empty chat, a sibling of the flamingo, the penguin and the others:
// it floats upright above "How can I help you?", bobbing gently, its back fin fluttering,
// its tail curling and uncurling a little and blinking now and then. Hover it and it
// spins once about its own axis while a couple of bubbles float up. Same strip and
// placement as the others, so the message doesn't move.

// The bob: a slow float up and down.
const bob = keyframes({
  "0%, 100%": { transform: "translateY(-1px)" },
  "50%": { transform: "translateY(1px)" },
});
// The back fin flutters: it narrows and widens quickly.
const flutter = keyframes({
  "0%, 100%": { transform: "scaleX(1) skewY(0deg)" },
  "25%": { transform: "scaleX(0.78) skewY(4deg)" },
  "50%": { transform: "scaleX(1) skewY(0deg)" },
  "75%": { transform: "scaleX(0.78) skewY(-4deg)" },
});
// The tail curls tighter and loosens a little.
const curl = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(6deg)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// The spin: a flip about the vertical axis, turning away and back.
const spin = keyframes({
  "0%": { transform: "scaleX(1)" },
  "50%": { transform: "scaleX(-1)" },
  "100%": { transform: "scaleX(1)" },
});
// A bubble drifts up and fades out.
const rise = keyframes({
  "0%": { transform: "translateY(0)", opacity: 0 },
  "15%": { opacity: 0.9 },
  "100%": { transform: "translateY(-16px)", opacity: 0 },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const SPIN_MS = 1200; // the length of the spin and bubble animations above

// A fixed palette, so it reads as a seahorse whatever the theme colour is.
const CORAL = "#f08a5d";
const DEEP = "#d9663a";
const BELLY = "#f9c9a8";
const FIN = "#f6b04a";
const INK = "#2a2320";
const BUBBLE = "#bfe6f2";

export default function EmptyChatSeahorse() {
  // Hovering starts a spin; a timer as long as the animation clears the flag, so it
  // finishes even after the pointer has left, can replay, and (with reduced motion,
  // where nothing animates and no animation-end fires) still ends.
  const [spinning, setSpinning] = useState(false);
  const spinNow = () => setSpinning(true);
  useEffect(() => {
    if (!spinning) return;
    const t = setTimeout(() => setSpinning(false), SPIN_MS);
    return () => clearTimeout(t);
  }, [spinning]);
  const once = (name: string, ease: string, delay = 0) =>
    spinning && {
      animation: `${name} ${SPIN_MS - delay}ms ${ease} ${delay}ms both`,
      "@media (prefers-reduced-motion: reduce)": { animation: "none" },
    };
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the seahorse is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the seahorse's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .bob": { animation: `${bob} 3.6s ease-in-out infinite`, ...still },
          "& .spinner": { ...once(spin, "ease-in-out") },
          "& .fin": { animation: `${flutter} 0.7s ease-in-out infinite`, ...still },
          "& .tail": { animation: `${curl} 4s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .bubbleA": { opacity: 0, ...once(rise, "ease-out") },
          "& .bubbleB": { opacity: 0, ...once(rise, "ease-out", 250) },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box, seen from the side, facing right, floating upright. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <g className="bob">
            <g className="spinner" style={{ transformOrigin: "48px 32px" }}>
              <g transform="translate(-6 0)">
                {/* The back fin, fluttering behind the body. */}
                <g className="fin" style={{ transformOrigin: "50px 28px" }}>
                  <path className="hit" onMouseEnter={spinNow} d="M50 20 C38 21 37 33 50 37 Z" fill={FIN} />
                  <path d="M50 23 C43 24 42 30 50 33" fill="none" stroke={DEEP} strokeWidth="0.8" strokeLinecap="round" />
                </g>
                {/* The tail: a spiral at the bottom, curling and uncurling a little. */}
                <g className="tail" style={{ transformOrigin: "50px 46px" }}>
                  <path
                    className="hit"
                    onMouseEnter={spinNow}
                    d="M50 46 C44 51 41 56 44 59.5 C47 62 51 60 50 57.5 C49.2 55.8 46.8 56.2 47.2 58"
                    fill="none"
                    stroke={CORAL}
                    strokeWidth="4"
                    strokeLinecap="round"
                  />
                </g>
                {/* The body: a thick curved belly, with pale rings across it. */}
                <path className="hit" onMouseEnter={spinNow} d="M46 14 C58 22 60 36 50 46" fill="none" stroke={CORAL} strokeWidth="12" strokeLinecap="round" />
                <path d="M52 16 C62 24 63 36 54 45" fill="none" stroke={BELLY} strokeWidth="3" strokeLinecap="round" />
                <g stroke={DEEP} strokeWidth="1" strokeLinecap="round">
                  <path d="M48 21 L58 22" />
                  <path d="M51 25 L61 26" />
                  <path d="M51 29.5 L61 29.5" />
                  <path d="M50.5 33.5 L60 33" />
                  <path d="M49 37.5 L58 37" />
                  <path d="M47 41.5 L55 40.5" />
                </g>
                {/* The head: round, with a small crest on top and a long tube snout. */}
                <path d="M40 7 L38.5 2.5 L42.5 4.5 L44.5 2.5 L46 5.5 L49 3.5 L49.5 7 Z" fill={DEEP} />
                <ellipse className="hit" onMouseEnter={spinNow} cx="46" cy="11" rx="7" ry="7" fill={CORAL} />
                <path className="hit" onMouseEnter={spinNow} d="M50 8 L69 10.5 C70.4 11.4 70.4 12.6 69 13.2 L50 16 Z" fill={CORAL} />
                <path d="M52 14.5 L67 12.8" fill="none" stroke={BELLY} strokeWidth="1.2" strokeLinecap="round" />
                <g className="eye" style={{ transformOrigin: "48px 9.5px" }}>
                  <circle cx="48" cy="9.5" r="2.2" fill={BELLY} />
                  <circle cx="48.4" cy="9.5" r="1.2" fill={INK} />
                </g>
              </g>
            </g>
          </g>
          {/* Bubbles: only while it spins, floating up in front of the snout. */}
          <circle className="bubbleA" cx="72" cy="26" r="2" fill="none" stroke={BUBBLE} strokeWidth="0.9" />
          <circle className="bubbleB" cx="77" cy="20" r="1.4" fill="none" stroke={BUBBLE} strokeWidth="0.9" />
        </svg>
      </Box>
    </Box>
  );
}
