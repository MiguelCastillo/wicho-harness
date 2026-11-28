import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A tarsier for the empty chat, a sibling of the penguin, the flamingo and the others:
// it clings to a thin upright branch above "How can I help you?", its long fingers
// wrapped round it, blinking slowly with its enormous eyes, turning its head a little,
// twitching its big thin ears and swaying its long tufted tail. Hover it and its eyes
// grow even wider while its head swivels about. Same strip and placement as the others,
// so the message doesn't move.

// The head turns a little, one way and the other, and rests.
const turn = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "30%": { transform: "rotate(-5deg)" },
  "60%": { transform: "rotate(4deg)" },
});
// A slow blink every few seconds.
const blink = keyframes({
  "0%, 90%, 100%": { transform: "scaleY(1)" },
  "94%": { transform: "scaleY(0.08)" },
});
// An ear twitch: a quick flick now and then.
const twitch = keyframes({
  "0%, 80%, 100%": { transform: "rotate(0deg)" },
  "84%": { transform: "rotate(-12deg)" },
  "88%": { transform: "rotate(5deg)" },
  "92%": { transform: "rotate(-8deg)" },
});
// The tail sways from its base.
const sway = keyframes({
  "0%, 100%": { transform: "rotate(-5deg)" },
  "50%": { transform: "rotate(6deg)" },
});
// The hover: the eyes grow wide, hold, and settle.
const wide = keyframes({
  "0%, 100%": { transform: "scale(1)" },
  "15%, 75%": { transform: "scale(1.22)" },
});
// The hover: the head swivels round to one side, then the other, then back.
const swivel = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "20%": { transform: "rotate(-14deg)" },
  "50%": { transform: "rotate(12deg)" },
  "75%": { transform: "rotate(-6deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const SWIVEL_MS = 1400; // the length of the hover animations above

// A fixed palette, so it reads as a tarsier whatever the theme colour is.
const FUR = "#8c7358";
const DARK = "#6b563f";
const BELLY = "#b39b7c";
const EAR = "#a58a6c";
const EARIN = "#d9b3a0";
const EYE = "#e9b84a";
const INK = "#1f1a16";
const BRANCH = "#6a4e34";

export default function EmptyChatTarsier() {
  // Hovering starts the wide-eyed swivel; a timer as long as the animation clears the flag,
  // so it replays, finishes after the pointer leaves, and (with reduced motion, where no
  // animation-end fires) still ends.
  const [wideEyed, setWideEyed] = useState(false);
  const startNow = () => setWideEyed(true);
  useEffect(() => {
    if (!wideEyed) return;
    const t = setTimeout(() => setWideEyed(false), SWIVEL_MS);
    return () => clearTimeout(t);
  }, [wideEyed]);
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // CREATURE_HEIGHT tall (the tarsier is drawn in a 96x64 box scaled to it); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the tarsier's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .head": {
            animation: `${turn} 9s ease-in-out infinite`,
            ...still,
          },
          "& .swiveler": {
            ...(wideEyed && { animation: `${swivel} ${SWIVEL_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .eyes": {
            ...(wideEyed && { animation: `${wide} ${SWIVEL_MS}ms ease-in-out`, "@media (prefers-reduced-motion: reduce)": { animation: "none" } }),
          },
          "& .lid": { animation: `${blink} 6s ease-in-out infinite`, ...still },
          "& .ear": { animation: `${twitch} 7s ease-in-out infinite`, ...still },
          "& .tail": { animation: `${sway} 3.4s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none", width: CREATURE_WIDTH, height: CREATURE_HEIGHT }}>
          {/* The thin upright branch it clings to, in front of it. */}
          <rect x="63" y="0.5" width="4" height="63.5" rx="2" fill={BRANCH} />
          {/* The very long, thin, bare tail: it hangs down from under the body and trails off
              to the left, about twice the body's length, swaying from its base, with a small
              tuft at the tip. */}
          <g className="tail" style={{ transformOrigin: "40px 54px" }}>
            <path d="M40 54 C36 59 30 61 22 61 C15 61 10 60 6.5 57.5" fill="none" stroke={DARK} strokeWidth="1.6" strokeLinecap="round" />
            <path d="M7.4 58.4 C4 57 2 54.4 2.6 52.4 C5.6 52.6 8 55 8.6 57.6 Z" fill={FUR} />
          </g>
          {/* The body: an upright, slim shape clinging, with a paler belly. */}
          <ellipse className="hit" onMouseEnter={startNow} cx="47" cy="42" rx="10" ry="16" fill={FUR} />
          <ellipse cx="51" cy="43" rx="5" ry="12" fill={BELLY} />
          {/* The legs: a folded thigh and a long foot reaching the branch, toes gripping with round tips. */}
          <path className="hit" onMouseEnter={startNow} d="M43 52 C48 62 56 62 62 56" fill="none" stroke={DARK} strokeWidth="4" strokeLinecap="round" />
          <path d="M60 54 L66 52 M61 56 L67 56 M60 58.5 L66 60" fill="none" stroke={DARK} strokeWidth="1.2" strokeLinecap="round" />
          <circle cx="66.4" cy="52" r="1.3" fill={EARIN} />
          <circle cx="67.4" cy="56" r="1.3" fill={EARIN} />
          <circle cx="66.4" cy="60" r="1.3" fill={EARIN} />
          {/* The arm reaching forward to the branch, with long thin fingers and round tips. */}
          <path className="hit" onMouseEnter={startNow} d="M50 32 C54 36 58 36 62 34" fill="none" stroke={FUR} strokeWidth="3.4" strokeLinecap="round" />
          <path d="M61 33 L67 30 M62 34.5 L68 34.5 M61 36 L67 38.5" fill="none" stroke={DARK} strokeWidth="1.1" strokeLinecap="round" />
          <circle cx="67.4" cy="29.6" r="1.2" fill={EARIN} />
          <circle cx="68.4" cy="34.5" r="1.2" fill={EARIN} />
          <circle cx="67.4" cy="38.8" r="1.2" fill={EARIN} />
          {/* The head turns about the neck; on hover an outer group swivels it further. */}
          <g className="swiveler" style={{ transformOrigin: "48px 28px" }}>
            <g className="head" style={{ transformOrigin: "48px 28px" }}>
              {/* Big thin ears at the back of the head, each twitching about its base. */}
              <g className="ear" style={{ transformOrigin: "42px 12px" }}>
                <path className="hit" onMouseEnter={startNow} d="M43 14 C34 10 31 3 35 0.8 C40 1 45 6 47 11 Z" fill={EAR} />
                <path d="M42.6 12 C37 9 35 5 37 3.4 C40 4 43 7 44.6 10.4 Z" fill={EARIN} />
              </g>
              {/* The round head and a tiny muzzle with a small nose. */}
              <circle className="hit" onMouseEnter={startNow} cx="52" cy="18" r="11.5" fill={FUR} />
              <ellipse cx="60.5" cy="23" rx="4" ry="3" fill={BELLY} />
              <circle cx="63.5" cy="22" r="1.2" fill={INK} />
              <path d="M58.5 25.6 C60 26.6 62 26.6 63.4 25.6" fill="none" stroke={INK} strokeWidth="0.7" strokeLinecap="round" />
              {/* The enormous round eye: a ring, a golden eyeball, a dark pupil; the lid blinks it. */}
              <g className="eyes" style={{ transformOrigin: "55px 16px" }}>
                <circle cx="55" cy="16" r="7" fill={DARK} />
                <g className="lid" style={{ transformOrigin: "55px 16px" }}>
                  <circle cx="55" cy="16" r="6" fill={EYE} />
                  <circle cx="56.4" cy="16" r="3.6" fill={INK} />
                  <circle cx="57.6" cy="14.2" r="1.1" fill="#ffffff" />
                </g>
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
