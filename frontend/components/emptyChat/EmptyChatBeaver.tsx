import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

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
// A soft dark outline round the main shapes, and the eye and nose colour.
const OUTLINE = "#2e1c10";
const INK = "#1f130b";
const line = { stroke: OUTLINE, strokeOpacity: 0.45, strokeWidth: 0.8, strokeLinejoin: "round" as const };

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
        // CREATURE_HEIGHT tall; its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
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
          "& .scale": { stroke: INK, strokeOpacity: 0.55 },
          "& .shine": { fill: theme.palette.common.white },
          "& .hit": { pointerEvents: "auto" },
        })}
      >
        {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
        <svg viewBox="0 0 96 64" style={{ display: "block", width: CREATURE_WIDTH, height: CREATURE_HEIGHT, overflow: "visible", pointerEvents: "none" }}>
          <g className="jolt">
            {/* The tail: a broad, flat, scaly paddle lying low on the ground behind, hinged at the back of the body. */}
            <g className="tail" style={{ transformOrigin: "24px 57px" }}>
              <path
                className="hit"
                onMouseEnter={perk}
                d="M27 56 C21 52.5 11 51.5 5 53 C1.5 54 1 60.5 4.5 62 C10 63.5 20 62.5 28 60.5 Z"
                fill={TAIL}
                {...line}
              />
              {/* Overlapping scale arcs in three rows. */}
              <path
                className="scale"
                d="M6 55 Q8.5 57.5 11 55 M12 54.5 Q14.5 57 17 54.5 M18 55 Q20.5 57.5 23 55 M4 58.5 Q6.5 61 9 58.5 M10 58.5 Q12.5 61 15 58.5 M16 58.5 Q18.5 61 21 58.5 M8 61.2 Q10.5 63 13 61.2 M14 61.2 Q16.5 63 19 61.2"
                fill="none"
                strokeWidth="0.8"
                strokeLinecap="round"
              />
            </g>
            {/* The far hind foot, on the other side of the body: it lies just behind the near
                one, a little higher and darker, with only its webbed toes peeking out ahead. */}
            <g fill={TAIL} {...line}>
              <path className="hit" onMouseEnter={perk} d="M40 62.6 C40 59.8 44 59 49 59.3 L56 59.8 C58 60 59.6 60.8 59.8 61.6 C60 62.3 59.4 62.6 58.6 62.6 Z" />
              <path d="M54.6 62.6 Q54.8 61.2 55.5 60.1 M57.2 62.6 Q57.5 61.4 58.2 60.5" fill="none" strokeLinecap="round" />
            </g>
            {/* The far arm, behind the body, reaching up to the far end of the stick. */}
            <path d="M63 42 C70 46 80 50 87 52" fill="none" stroke={OUTLINE} strokeOpacity={0.45} strokeWidth="4.8" strokeLinecap="round" />
            <path d="M63 42 C70 46 80 50 87 52" fill="none" stroke={DARK} strokeWidth="4" strokeLinecap="round" />
            {/* The far paw, behind the stick, its fingers curled over the top of it. */}
            <g className="paws">
              <ellipse cx="88" cy="52.2" rx="3" ry="2.7" fill={DARK} {...line} />
            </g>
            {/* The body: sitting up on its haunches, a hunched pear shape (high rounded back,
                widest at the bottom, narrowing into the neck), with a lighter chest. */}
            <g className="body" style={{ transformOrigin: "46px 64px" }}>
              <path
                className="hit"
                onMouseEnter={perk}
                d="M22 58 C20 44 28 28 44 26 C54 25 60 28 64 32 C66 40 66 50 62 56 C58 62 48 63.5 38 63.5 C30 63.5 24 62 22 58 Z"
                fill={FUR}
                {...line}
              />
              {/* The big haunch it sits on. */}
              <ellipse cx="36" cy="52" rx="12" ry="10" fill={DARK} fillOpacity={0.22} />
              <path d="M58 40 C62 46 62 54 56 60 C52 62 46 62.5 42 62 C50 58 56 50 58 40 Z" fill={LIGHT} fillOpacity={0.7} />
              <path d="M28 40 C30 32 37 27.5 46 26.8" fill="none" stroke={DARK} strokeOpacity={0.5} strokeWidth="1.2" strokeLinecap="round" />
            </g>
            {/* The near hind foot: big, flat and webbed, resting forward on the ground under
                the haunch, with toe creases at its front. */}
            <g fill={DARK} {...line}>
              <path className="hit" onMouseEnter={perk} d="M27 64 C27 60.5 31 59.4 37 59.8 L49 60.6 C51 60.7 53 61.3 53.6 62.4 C54 63.4 53.2 64 52 64 Z" />
              <path d="M46.6 64 Q46.9 62.5 47.7 61.2 M49.6 64 Q50 62.7 50.8 61.5" fill="none" strokeLinecap="round" />
            </g>
            {/* The head: big and blunt on a thick neck, with a rounded crown sloping to a broad
                muzzle; a round ear (darker inside) peeking over the top, a big shiny eye, a
                soft cheek, a lighter muzzle with whisker dots, a rounded dark nose and big
                orange front teeth, nodding as it gnaws. */}
            <g className="head" style={{ transformOrigin: "64px 46px" }}>
              <circle cx="64.5" cy="27" r="3.6" fill={DARK} {...line} />
              <circle cx="64.5" cy="27" r="1.8" fill="#3a2414" />
              <path
                className="hit"
                onMouseEnter={perk}
                d="M60 36 C60 28 67 25 74 26 C80 27 85 30 87.5 34.5 C90 38 90.5 43 88 46 C85.5 49 80 49.5 75 49 C67 48.5 60 44 60 36 Z"
                fill={FUR}
                {...line}
              />
              <path d="M66 29 C69 27 73 26.6 76 27.2" fill="none" stroke={LIGHT} strokeOpacity={0.45} strokeWidth="1" strokeLinecap="round" />
              <ellipse cx="83" cy="42.5" rx="6.5" ry="5.2" fill={LIGHT} />
              <ellipse cx="77" cy="41.6" rx="2.4" ry="1.4" fill="#e8977a" fillOpacity={0.5} />
              <g fill={INK} fillOpacity={0.5}>
                <circle cx="81.6" cy="41.6" r="0.45" />
                <circle cx="83.6" cy="42.6" r="0.45" />
                <circle cx="81.4" cy="43.8" r="0.45" />
              </g>
              <path d="M85 37.6 C85.5 36.2 88.5 35.8 89.6 37 C90.4 38 89.4 40 87.6 40.2 C86 40.3 84.7 39 85 37.6 Z" fill={INK} />
              <circle className="shine" cx="87.6" cy="37.2" r="0.6" fillOpacity={0.7} />
              <path d="M85.6 45 Q86.8 46.2 88.2 45.2" fill="none" stroke={INK} strokeWidth="0.7" strokeLinecap="round" />
              <g stroke="#a8601a" strokeWidth="0.5">
                <rect x="81.2" y="46.8" width="3" height="6.2" rx="1" fill={TOOTH} />
                <rect x="84.2" y="46.8" width="3" height="6.2" rx="1" fill={TOOTH} />
              </g>
              <g className="eye" style={{ transformOrigin: "75.5px 34px" }}>
                <circle cx="75.5" cy="34" r="2.7" fill={INK} />
                <circle className="shine" cx="76.4" cy="33" r="0.95" />
                <circle className="shine" cx="74.8" cy="35.1" r="0.4" />
              </g>
            </g>
            {/* A little stick held up to the teeth in both front paws. */}
            <g className="stick">
              <rect x="76" y="51" width="19" height="4.5" rx="2.2" fill="#b98b5a" />
              <path d="M84 51.5 L84 55 M90 51.5 L90 55" stroke="#7d5c3a" strokeWidth="0.8" />
              <circle cx="94" cy="53.2" r="1.6" fill="#e0c9a6" />
            </g>
            {/* The near arm, short and thick, from the chest to its paw, which wraps round the
                front of the stick with its fingers showing. */}
            <g className="paws" fill={DARK}>
              <path d="M61 43 C65 48 71 51.5 77 53" fill="none" stroke={OUTLINE} strokeOpacity={0.45} strokeWidth="5.8" strokeLinecap="round" />
              <path d="M61 43 C65 48 71 51.5 77 53" fill="none" stroke={FUR} strokeWidth="5" strokeLinecap="round" />
              <ellipse className="hit" onMouseEnter={perk} cx="79" cy="53.4" rx="3.4" ry="3" {...line} />
              <path d="M78.2 50.9 Q77.4 53.3 78.2 55.8 M80.6 50.8 Q79.8 53.3 80.6 55.9" fill="none" stroke={OUTLINE} strokeOpacity={0.5} strokeWidth="0.6" strokeLinecap="round" />
              <ellipse className="hit" onMouseEnter={perk} cx="88" cy="52.2" rx="3" ry="2.7" fillOpacity={0} />
            </g>
          </g>
        </svg>
      </Box>
    </Box>
  );
}
