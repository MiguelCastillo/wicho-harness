import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A blue-footed booby for the empty chat, a sibling of the penguin and the flamingo:
// it stands above "How can I help you?" and marches slowly on the spot, proudly lifting
// one big blue foot and then the other, its body bobbing a little and its eye blinking now
// and then. Hover it and it does a quick stomping dance with a small tilt of the head.
// Same strip and placement as the others, so the message doesn't move.

// The march: one foot lifts high while the other stays down, then the other way round.
const marchA = keyframes({
  "0%, 50%, 100%": { transform: "translateY(0)" },
  "25%": { transform: "translateY(-5px) rotate(-8deg)" },
});
const marchB = keyframes({
  "0%, 50%, 100%": { transform: "translateY(0)" },
  "75%": { transform: "translateY(-5px) rotate(-8deg)" },
});
// The body bobs up a touch with each step (twice per march cycle).
const bob = keyframes({
  "0%, 50%, 100%": { transform: "translateY(0)" },
  "25%, 75%": { transform: "translateY(-1px)" },
});
// A blink every few seconds.
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "95.5%": { transform: "scaleY(0.1)" },
});
// The stomp: each foot slams down quickly, several times, one after the other.
const stompA = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "8%, 40%, 72%": { transform: "translateY(-6px)" },
  "16%, 48%, 80%": { transform: "translateY(0)" },
});
const stompB = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "24%, 56%, 88%": { transform: "translateY(-6px)" },
  "32%, 64%, 96%": { transform: "translateY(0)" },
});
// The dance rocks the body a little in time with the stomps.
const shake = keyframes({
  "0%, 100%": { transform: "translateY(0)" },
  "12%, 28%, 44%, 60%, 76%, 92%": { transform: "translateY(-1.5px)" },
  "20%, 36%, 52%, 68%, 84%": { transform: "translateY(0)" },
});
// The head tilts to one side and back, once, during the dance.
const tilt = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "20%, 80%": { transform: "rotate(-12deg)" },
  "50%": { transform: "rotate(8deg)" },
});
// Reduced motion: nothing animates (the hover's timer still ends).
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

const DANCE_MS = 1000; // the length of the stomp, shake and tilt animations above

// A fixed palette, so it reads as a booby whatever the theme colour is.
const BROWN = "#7a6a58";
const DARK = "#5c4e40";
const WHITE = "#f6f3ec";
const FACE = "#efe4cf";
const BEAK = "#8a9fb0";
const BEAK_DARK = "#6b8095";
const BLUE = "#1fa7e8";
const BLUE_DEEP = "#0e86c4";
const EYE = "#2a2420";
const RING = "#f2d34a";

export default function EmptyChatBooby() {
  // Hovering starts the dance; a timer as long as the animation clears the flag, so it
  // finishes even after the pointer has left, can replay, and (with reduced motion, where
  // nothing animates and no animation-end fires) still ends.
  const [dancing, setDancing] = useState(false);
  const danceNow = () => setDancing(true);
  useEffect(() => {
    if (!dancing) return;
    const t = setTimeout(() => setDancing(false), DANCE_MS);
    return () => clearTimeout(t);
  }, [dancing]);
  const dance = (name: string) => ({
    animation: `${name} ${DANCE_MS}ms ease-in-out`,
    "@media (prefers-reduced-motion: reduce)": { animation: "none" },
  });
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
        // Only the booby's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={{
          "& .bob": { animation: `${bob} 2.4s ease-in-out infinite`, ...still },
          "& .shaker": { ...(dancing && dance(shake)) },
          "& .footA": {
            animation: `${marchA} 2.4s ease-in-out infinite`,
            ...still,
            ...(dancing && dance(stompA)),
          },
          "& .footB": {
            animation: `${marchB} 2.4s ease-in-out infinite`,
            ...still,
            ...(dancing && dance(stompB)),
          },
          "& .head": { ...(dancing && dance(tilt)) },
          "& .eye": { animation: `${blink} 5s ease-in-out infinite`, ...still },
          "& .hit": { pointerEvents: "auto" },
        }}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ width: CREATURE_WIDTH, height: CREATURE_HEIGHT, display: "block", overflow: "visible", pointerEvents: "none" }}>
          {/* The big blue webbed feet, each a fan with three toes, and a short leg up to the body. */}
          <g className="footA" style={{ transformOrigin: "46px 60px" }}>
            <path d="M44 48 L44 59" stroke={BLUE_DEEP} strokeWidth="2.6" strokeLinecap="round" fill="none" />
            <path className="hit" onMouseEnter={danceNow} d="M38 63.8 C40 59.6 44 59.2 46 60 C50 58.8 56 60.4 58 64 C54 63 52 63.8 50 64 C48 63.2 46 64 44 63.8 C42 63 40 64 38 63.8 Z" fill={BLUE} />
          </g>
          <g className="footB" style={{ transformOrigin: "58px 60px" }}>
            <path d="M56 48 L56 59" stroke={BLUE_DEEP} strokeWidth="2.6" strokeLinecap="round" fill="none" />
            <path className="hit" onMouseEnter={danceNow} d="M50 63.8 C52 59.6 56 59.2 58 60 C62 58.8 68 60.4 70 64 C66 63 64 63.8 62 64 C60 63.2 58 64 56 63.8 C54 63 52 64 50 63.8 Z" fill={BLUE_DEEP} />
          </g>
          <g className="bob">
            <g className="shaker">
              {/* The pointed tail, trailing out behind. */}
              <path d="M34 40 L14 55 L38 52 Z" fill={DARK} />
              {/* The body: a brown-grey back, a white chest on the front. */}
              <ellipse className="hit" onMouseEnter={danceNow} cx="47" cy="38" rx="18" ry="13" fill={BROWN} transform="rotate(-8 47 38)" />
              <path d="M52 27 C64 28 68 38 62 46 C58 50 52 50 48 48 C54 44 55 34 52 27 Z" fill={WHITE} />
              {/* The folded wing along the back, ending in a point over the tail. */}
              <path className="hit" onMouseEnter={danceNow} d="M56 30 C46 28 36 32 24 46 C36 48 48 46 56 38 Z" fill={DARK} />
              {/* The neck, the same pale streaky brown as the head (a booby's white starts at the breast), rising to the head. */}
              <path d="M52 30 C54 22 58 18 62 17 L66 22 C64 28 64 32 60 34 Z" fill={FACE} />
              {/* The head tilts about the neck; the long pointed beak goes with it. */}
              <g className="head" style={{ transformOrigin: "62px 20px" }}>
                <circle className="hit" onMouseEnter={danceNow} cx="63" cy="14" r="7" fill={FACE} />
                <path d="M69 11.6 L86 17.6 L69 18.6 Z" fill={BEAK} />
                <path d="M69 16 L86 17.6 L69 19.6 C70 18.6 70 17.4 69 16 Z" fill={BEAK_DARK} />
                <g className="eye" style={{ transformOrigin: "65.5px 12.5px" }}>
                  <circle cx="65.5" cy="12.5" r="2.4" fill={RING} />
                  <circle cx="66" cy="12.5" r="1.2" fill={EYE} />
                </g>
              </g>
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
