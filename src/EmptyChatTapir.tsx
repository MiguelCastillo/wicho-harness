import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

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

// Shapes shared by the drawing and the clip that cuts the pale part (96x64 box, ground at y=64).
const BODY = "M8 34 C6 18 16 5 30 5 C40 5 46 12 54 14 C58 16 58 30 56 40 C54 48 48 48 40 48 C26 48 12 48 8 34 Z";
const REAR_NEAR = "M9 36 L26 36 L25 52 Q26 56 25 60 L25 62 Q25 64 23 64 L13 64 Q11 64 11 62 L12 58 Q9 52 9 36 Z";
const REAR_FAR = "M20 38 L36 38 L35 52 Q36 56 35 60 L35 62 Q35 64 33 64 L23 64 Q21 64 21 62 L22 58 Q19 52 20 38 Z";
const FRONT_NEAR = "M38 38 L55 38 L54 52 Q55 56 54 60 L54 62 Q54 64 52 64 L42 64 Q40 64 40 62 L41 58 Q38 52 38 38 Z";
const FRONT_FAR = "M45 38 L61 38 L60 52 Q61 56 60 60 L60 62 Q60 64 58 64 L48 64 Q46 64 46 62 L47 58 Q44 52 45 38 Z";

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
        // 4rem tall (the tapir is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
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
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <defs>
            {/* The pale part is cut to the body and the rear legs, so the black/pale boundary follows their shapes. */}
            <clipPath id="tapirPaleClip">
              <path d={BODY} />
              <path d={REAR_NEAR} />
              <path d={REAR_FAR} />
            </clipPath>
          </defs>
          <g className="body" style={{ transformOrigin: "30px 64px" }}>
            {/* A tiny tail at the rump. */}
            <path d="M9 24 C4 24 2 29 4 33 C6 31 8 30.5 10 30 Z" fill={SHADE} />
            {/* The far legs, a shade apart from the near ones. */}
            <path className="hit" onMouseEnter={sniffNow} d={REAR_FAR} fill={SHADE} />
            <path className="hit" onMouseEnter={sniffNow} d={FRONT_FAR} fill="#3a3d43" />
            {/* The body: a pear, the rump higher and rounder than the shoulders, black all over first... */}
            <path className="hit" onMouseEnter={sniffNow} d={BODY} fill={BLACK} />
            <path className="hit" onMouseEnter={sniffNow} d={REAR_NEAR} fill={BLACK} />
            <path className="hit" onMouseEnter={sniffNow} d={FRONT_NEAR} fill={BLACK} />
            {/* ...then pale grey from mid-body back, with a curved edge. */}
            <g clipPath="url(#tapirPaleClip)">
              <path d="M0 0 H33 C38 12 30 24 35 34 C38 42 33 54 36 66 H0 Z" fill={GREY} />
              <path d="M0 40 H36 V48 H0 Z" fill={SHADE} opacity="0.35" />
            </g>
            {/* Knees and little hooves. */}
            <path d="M12 62 H24 V64 H12 Z M22 62 H34 V64 H22 Z M41 62 H53 V64 H41 Z M48 62 H60 V64 H48 Z" fill="#101114" />
            {/* The head, snout and ear swing together when it sniffs. */}
            <g className="head" style={{ transformOrigin: "54px 24px" }}>
              <path className="hit" onMouseEnter={sniffNow} d="M50 13 C58 8 68 10 72 16 C75 20 76 26 76 30 L74 38 C70 42 60 42 54 38 C50 32 48 18 50 13 Z" fill={BLACK} />
              {/* The snout: a long soft trunk-like nose drooping past the mouth, with a pale tip. */}
              <g className="snout" style={{ transformOrigin: "72px 22px" }}>
                <path className="hit" onMouseEnter={sniffNow} d="M70 20 C78 18 84 22 85 30 C86 38 88 46 87 52 C86 56 81 56 81 52 C81 46 80 38 77 33 C74 31 72 33 70 34 Z" fill={BLACK} />
                <path d="M81.2 48 C82 46.6 86.4 46.6 87 48.6 C87.4 53 86 56 84 56 C82 56 80.8 53 81.2 48 Z" fill={SHADE} />
                <circle cx="84.6" cy="52" r="0.7" fill={BLACK} />
              </g>
              {/* The ear: small and round with a white rim. */}
              <g className="ear" style={{ transformOrigin: "56px 13px" }}>
                <circle className="hit" onMouseEnter={sniffNow} cx="56" cy="10" r="4.4" fill={BLACK} />
                <path d="M51.8 9 C52.2 5.8 54.6 5.2 56.2 5.4 C58.6 5.8 60 7.6 60.2 9 C57.6 7.6 54.4 7.6 51.8 9 Z" fill={WHITE} />
              </g>
              <g className="eye" style={{ transformOrigin: "66px 21px" }}>
                <circle cx="66" cy="21" r="1.8" fill={WHITE} />
                <circle cx="66.4" cy="21" r="1.1" fill="#0c0d10" />
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
