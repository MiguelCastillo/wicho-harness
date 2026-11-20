import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A beaver for the empty chat, a sibling of the flamingo, hedgehog and crab: it sits above
// "How can I help you?" gnawing a small stick in its front paws while its flat tail
// slaps the ground now and then; hover it and the tail slaps faster for a few seconds.
// Same strip and placement as the others, so the message doesn't move.
const SLOW_MS = 6000; // one slap round when calm
const FAST_MS = 1400; // one slap round while hovered
const FAST_FOR_MS = 4200; // how long a hover keeps the tail quick

// The tail pivots at the back of the body. It is on the left, so turning it clockwise lifts it.
const slap = keyframes({
  "0%, 58%, 100%": { transform: "rotate(0deg)" },
  "68%": { transform: "rotate(24deg)" },
  "73%": { transform: "rotate(-2deg)" },
  "78%": { transform: "rotate(9deg)" },
  "83%": { transform: "rotate(0deg)" },
});
// The whole body gives a tiny jolt when the tail comes down.
const jolt = keyframes({
  "0%, 71%, 100%": { transform: "translateY(0)" },
  "73%": { transform: "translateY(1px)" },
  "76%": { transform: "translateY(0)" },
});

// Gnawing: the head dips quickly a few times, then rests; the stick and paws follow.
const gnaw = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "6%": { transform: "rotate(4deg)" },
  "12%": { transform: "rotate(0deg)" },
  "18%": { transform: "rotate(4deg)" },
  "24%": { transform: "rotate(0deg)" },
  "30%": { transform: "rotate(4deg)" },
  "36%, 95%": { transform: "rotate(0deg)" },
});
const chew = keyframes({
  "0%, 100%": { transform: "translate(0, 0)" },
  "6%": { transform: "translate(-0.8px, 0.8px)" },
  "12%": { transform: "translate(0, 0)" },
  "18%": { transform: "translate(-0.8px, 0.8px)" },
  "24%": { transform: "translate(0, 0)" },
  "30%": { transform: "translate(-0.8px, 0.8px)" },
  "36%, 95%": { transform: "translate(0, 0)" },
});
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "96%": { transform: "scaleY(0.1)" },
});
const breathe = keyframes({
  "0%, 100%": { transform: "scale(1, 1)" },
  "50%": { transform: "scale(1.01, 1.025)" },
});

// Reduced motion: nothing moves.
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

// A fixed brown palette so it reads as a beaver whatever the theme colour is.
const FUR = "#8a5a33";
const DARK = "#5a3920";
const TAIL = "#3f2a1a";
const LIGHT = "#d9b184";
const TOOTH = "#f4a63c";

export default function EmptyChatBeaver() {
  // Hovering makes the tail quick; a timer ends it, so it settles even after the pointer
  // has left, and a new hover starts it again.
  const [fast, setFast] = useState(false);
  const [hoverId, setHoverId] = useState(0);
  const perk = () => {
    setFast(true);
    setHoverId((n) => n + 1);
  };
  useEffect(() => {
    if (!fast) return;
    const t = setTimeout(() => setFast(false), FAST_FOR_MS);
    return () => clearTimeout(t);
  }, [fast, hoverId]);
  const slapMs = fast ? FAST_MS : SLOW_MS;
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the beaver is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the beaver's own shapes take the pointer.
        pointerEvents: "none",
      }}
    >
      <Box
        sx={(theme) => ({
          "& .jolt": { animation: `${jolt} ${slapMs}ms linear infinite`, ...still },
          "& .tail": { animation: `${slap} ${slapMs}ms ease-in-out infinite`, ...still },
          "& .head": { animation: `${gnaw} 7s ease-in-out infinite`, ...still },
          "& .stick": { animation: `${chew} 7s ease-in-out infinite`, ...still },
          "& .paws": { animation: `${chew} 7s ease-in-out infinite`, ...still },
          "& .eye": { animation: `${blink} 6s ease-in-out infinite`, ...still },
          "& .body": { animation: `${breathe} 4s ease-in-out infinite`, ...still },
          "& .eyeball": { fill: theme.palette.background.paper },
          "& .scale": { stroke: "#1f130b", strokeOpacity: 0.55 },
          "& .hit": { pointerEvents: "auto" },
        })}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
          <g className="jolt">
            {/* The flat tail: a paddle with a scaly pattern, hinged at the back of the body. */}
            <g className="tail" style={{ transformOrigin: "24px 54px" }}>
              <path
                className="hit"
                onMouseEnter={perk}
                d="M26 54 C20 44 7 42 2 49 C-2 56 2 63 9 63.5 C16 64 22 61 27 59 Z"
                fill={TAIL}
              />
              {/* Overlapping scale arcs in rows. */}
              <path
                className="scale"
                d="M6 50 Q9 53 12 50 M13 47 Q16 50 19 47 M4 56 Q7 59 10 56 M11 54 Q14 57 17 54 M18 52 Q21 55 24 52 M8 61 Q11 63 14 61 M16 59 Q19 62 22 59"
                fill="none"
                strokeWidth="0.8"
                strokeLinecap="round"
              />
            </g>
            {/* Back feet. */}
            <g fill={DARK}>
              <rect className="hit" onMouseEnter={perk} x="26" y="58" width="13" height="6" rx="3" />
              <rect className="hit" onMouseEnter={perk} x="50" y="58" width="12" height="6" rx="3" />
            </g>
            {/* The body: a plump barrel with a lighter belly. */}
            <g className="body" style={{ transformOrigin: "46px 64px" }}>
              <ellipse className="hit" onMouseEnter={perk} cx="46" cy="46" rx="27" ry="18" fill={FUR} />
              <path d="M28 56 C38 63 56 63 66 55 C58 59 38 59 28 56 Z" fill={LIGHT} />
              <path d="M26 40 C32 33 44 30 56 32" fill="none" stroke={DARK} strokeOpacity={0.5} strokeWidth="1.2" strokeLinecap="round" />
            </g>
            {/* The head: round, with a small round ear, a lighter muzzle, a dark nose and big orange front teeth, nodding as it gnaws. */}
            <g className="head" style={{ transformOrigin: "64px 48px" }}>
              <ellipse className="hit" onMouseEnter={perk} cx="72" cy="40" rx="14" ry="12" fill={FUR} />
              <circle cx="64" cy="30" r="4.2" fill={DARK} />
              <circle cx="64" cy="30" r="2" fill={LIGHT} fillOpacity={0.6} />
              <ellipse cx="81" cy="44" rx="7" ry="5.2" fill={LIGHT} />
              <ellipse cx="85.5" cy="39.5" rx="3.4" ry="2.6" fill="#2b1a10" />
              <rect x="80.2" y="45" width="3.2" height="6.5" rx="1" fill={TOOTH} />
              <rect x="83.4" y="45" width="3.2" height="6.5" rx="1" fill={TOOTH} />
              <path d="M83.4 45.2 L83.4 51.2" stroke="#a8601a" strokeWidth="0.5" />
              <g className="eye" style={{ transformOrigin: "76px 35px" }}>
                <circle className="eyeball" cx="76" cy="35" r="2.6" />
                <circle cx="76.6" cy="35.2" r="1.5" fill="#1f130b" />
              </g>
            </g>
            {/* A little stick held up to the teeth in both front paws. */}
            <g className="stick">
              <rect x="77" y="50" width="18" height="4.5" rx="2.2" fill="#b98b5a" />
              <path d="M84 50.5 L84 54 M89 50.5 L89 54" stroke="#7d5c3a" strokeWidth="0.8" />
              <circle cx="94" cy="52" r="1.6" fill="#e0c9a6" />
            </g>
            <g className="paws" fill={DARK}>
              <circle className="hit" onMouseEnter={perk} cx="79" cy="53" r="3.4" />
              <circle className="hit" onMouseEnter={perk} cx="89" cy="53" r="3.4" />
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
