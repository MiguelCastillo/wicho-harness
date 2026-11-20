import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";

// A hedgehog for the empty chat, a sibling of the flamingo and the crab: it shuffles
// slowly along above "How can I help you?" on little feet, nose twitching, and turns
// round at each end; hover it and it curls up into a spiky ball, then unrolls. Same
// strip and placement as the others, so the message doesn't move.
const RANGE = 140; // px each side of centre on a wide screen; the strip scales it down on a narrow one

// A 24s cycle: walk right for about ten seconds, rest, turn, walk back, rest, turn.
// WALKS are where the two walks start and end, in percent of the cycle.
const WALKS = [
  [2, 44],
  [52, 94],
] as const;
const pct = (n: number) => `${n.toFixed(2)}%`;

const at = (f: number) => `translateX(calc(var(--range) * ${f}))`;
const shuffle = keyframes({
  "0%": { transform: at(-1) },
  [pct(WALKS[0][0])]: { transform: at(-1) },
  [pct(WALKS[0][1])]: { transform: at(1) },
  [pct(WALKS[1][0])]: { transform: at(1) },
  [pct(WALKS[1][1])]: { transform: at(-1) },
  "100%": { transform: at(-1) },
});
// Facing: right on the way out, flipped on the way back; each turn takes about a second.
const turn = keyframes({
  "0%, 45%": { transform: "scaleX(1)" },
  "49%, 95%": { transform: "scaleX(-1)" },
  "99%, 100%": { transform: "scaleX(1)" },
});

// Keyframes that move only while it walks: `steps` swings per walk, from and back to rest.
const STEPS = 40;
const whileWalking = (valueAt: (k: number) => string, rest: string) => {
  const f: Record<string, { transform: string }> = { "0%": { transform: rest }, "100%": { transform: rest } };
  for (const [s, e] of WALKS) {
    for (let k = 0; k <= STEPS; k++) {
      f[pct(s + ((e - s) * k) / STEPS)] = { transform: k === 0 || k === STEPS ? rest : valueAt(k) };
    }
  }
  return keyframes(f);
};
// Two pairs of feet, half a stride apart: each one slides back and lifts as it returns.
const footA = whileWalking((k) => (k % 2 === 0 ? "translate(3px, 0)" : "translate(-3px, -2px)"), "translate(0, 0)");
const footB = whileWalking((k) => (k % 2 === 0 ? "translate(-3px, -2px)" : "translate(3px, 0)"), "translate(0, 0)");
// The body rocks a little with each step.
const rock = whileWalking((k) => (k % 2 === 0 ? "translateY(0)" : "translateY(-1px)"), "translateY(0)");

// The nose: small, quick sniffs, then a rest.
const sniff = keyframes({
  "0%, 40%, 100%": { transform: "translate(0, 0)" },
  "46%": { transform: "translate(0.8px, -1.6px)" },
  "52%": { transform: "translate(0, 0.4px)" },
  "58%": { transform: "translate(0.8px, -1.6px)" },
  "64%": { transform: "translate(0, 0)" },
});
// The head dips a little as it walks, and the eye blinks now and then.
const bob = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "50%": { transform: "rotate(3deg)" },
});
const blink = keyframes({
  "0%, 92%, 100%": { transform: "scaleY(1)" },
  "96%": { transform: "scaleY(0.1)" },
});

// Curling up: it rolls into a round ball, holds, and opens again. The head and feet
// tuck in while the body (spines included) swells to a circle.
const CURL_MS = 3200; // the length of the curl animations below
const ball = keyframes({
  "0%, 100%": { transform: "scale(1, 1)" },
  "22%, 72%": { transform: "scale(0.86, 1.32)" },
});
const tuck = keyframes({
  "0%, 100%": { transform: "translate(0, 0) scale(1)", opacity: 1 },
  "18%, 76%": { transform: "translate(-16px, 6px) scale(0.5)", opacity: 0 },
});
const lift = keyframes({
  "0%, 100%": { transform: "translateY(0)", opacity: 1 },
  "18%, 76%": { transform: "translateY(-8px)", opacity: 0 },
});
// A small shiver of the spines as it settles into the ball.
const bristle = keyframes({
  "0%, 100%": { transform: "rotate(0deg)" },
  "26%": { transform: "rotate(-2deg)" },
  "32%": { transform: "rotate(2deg)" },
  "38%": { transform: "rotate(-1.5deg)" },
  "44%, 70%": { transform: "rotate(0deg)" },
});

// Reduced motion: nothing moves; curling is not shown.
const still = { "@media (prefers-reduced-motion: reduce)": { animation: "none" } };

// A fixed palette so it reads as a hedgehog on any theme colour.
const SPINE_DARK = "#4a3020";
const SPINE_LIGHT = "#8a6440";
const TAN = "#dcb88e";
const TAN_DEEP = "#c49a6c";
const BELLY = "#ecd3b0";
const INK = "#2a1a10";

// The spines: a jagged crown over the top of the body. Each layer is a ring of long
// points; `phase` shifts the points so the paler layer shows between the dark ones.
const crown = (n: number, outX: number, outY: number, inX: number, inY: number, phase: number) => {
  const cx = 42;
  const cy = 46;
  const pts: string[] = [];
  for (let i = 0; i <= n; i++) {
    const a = Math.PI * (1.0 + (1.0 * (i + phase)) / n);
    const out = i % 2 === 0;
    const rx = out ? outX : inX;
    const ry = out ? outY : inY;
    pts.push(`${(cx + rx * Math.cos(a)).toFixed(1)},${(cy + ry * Math.sin(a)).toFixed(1)}`);
  }
  return `M${pts.join(" L")} Z`;
};
const SPINES_BACK = crown(22, 38, 34, 27, 21, 0.5);
const SPINES = crown(18, 35, 31, 25, 19, 0);

export default function EmptyChatHedgehog() {
  // Hovering starts a curl; a timer as long as the curl clears it, so it unrolls even
  // after the pointer has left, can replay, and (with reduced motion, where nothing
  // animates and no animation-end fires) still ends.
  const [curled, setCurled] = useState(false);
  const curlNow = () => setCurled(true);
  useEffect(() => {
    if (!curled) return;
    const t = setTimeout(() => setCurled(false), CURL_MS);
    return () => clearTimeout(t);
  }, [curled]);
  const once = (name: string) => ({ animation: `${name} ${CURL_MS}ms ease-in-out`, ...still });
  return (
    <Box
      aria-hidden
      sx={{
        position: "absolute",
        // 4rem tall (the hedgehog is 64px); its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: "4rem",
        display: "flex",
        justifyContent: "center",
        alignItems: "flex-end",
        // Only the hedgehog's own shapes take the pointer.
        pointerEvents: "none",
        "--range": "min(8.75rem, calc(50vw - 4rem))",
        color: "primary.main",
      }}
    >
      <Box sx={{ animation: `${shuffle} 24s ease-in-out infinite`, ...still }}>
        <Box
          sx={(theme) => ({
            animation: `${turn} 24s ease-in-out infinite`,
            ...still,
            "& .rock": { animation: `${rock} 24s linear infinite`, ...still },
            "& .footA": { animation: `${footA} 24s linear infinite`, ...still },
            "& .footB": { animation: `${footB} 24s linear infinite`, ...still },
            "& .head": { animation: `${bob} 4s ease-in-out infinite`, ...still },
            "& .nose": { animation: `${sniff} 5s ease-in-out infinite`, ...still },
            "& .eye": { animation: `${blink} 6s ease-in-out infinite`, ...still },
            ...(curled && {
              "& .ball": once(ball),
              "& .head": once(tuck),
              "& .feet": once(lift),
              "& .spines": once(bristle),
            }),
            "& .shine": { stroke: theme.palette.background.paper, strokeOpacity: 0.3 },
            "& .eyeball": { fill: theme.palette.background.paper },
            "& .hit": { pointerEvents: "auto" },
          })}
        >
          {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
          <svg width="96" height="64" viewBox="0 0 96 64" style={{ display: "block", overflow: "visible", pointerEvents: "none" }}>
            {/* Four little feet; the far ones are paler. */}
            <g className="feet" style={{ transformOrigin: "44px 60px" }}>
              <g fill={TAN_DEEP}>
                <g className="footB">
                  <rect x="24" y="58" width="8" height="6" rx="3" fillOpacity={0.45} />
                  <rect className="hit" onMouseEnter={curlNow} x="58" y="58" width="8" height="6" rx="3" fillOpacity={0.45} />
                </g>
                <g className="footA">
                  <rect className="hit" onMouseEnter={curlNow} x="32" y="58" width="9" height="6" rx="3" fillOpacity={0.75} />
                  <rect className="hit" onMouseEnter={curlNow} x="66" y="58" width="9" height="6" rx="3" fillOpacity={0.75} />
                </g>
              </g>
            </g>
            {/* The body and spines swell into a ball when curled, growing from the ground. */}
            <g className="rock">
              <g className="ball" style={{ transformOrigin: "42px 64px" }}>
                <ellipse className="hit" onMouseEnter={curlNow} cx="42" cy="46" rx="26" ry="18" fill={BELLY} />
                <g className="spines" style={{ transformOrigin: "42px 60px" }}>
                  <path className="hit" onMouseEnter={curlNow} d={SPINES_BACK} fill={SPINE_LIGHT} stroke={SPINE_LIGHT} strokeWidth="1" strokeLinejoin="round" />
                  <path className="hit" onMouseEnter={curlNow} d={SPINES} fill={SPINE_DARK} stroke={SPINE_DARK} strokeWidth="1" strokeLinejoin="round" />
                  <path className="shine" d="M16 40 C24 30 38 24 52 27" fill="none" strokeWidth="1.2" strokeLinecap="round" />
                </g>
              </g>
              {/* The head: a pointed face under the front of the spines, nodding about the neck. */}
              <g className="head" style={{ transformOrigin: "64px 52px" }}>
                <path className="hit" onMouseEnter={curlNow} d="M58 40 C66 38 78 45 95 54 C95 58 88 60 80 60 L60 60 Z" fill={TAN} />
                <path d="M60 41 C62 37 68 37 70 41 C69 45 63 46 60 44 Z" fill={TAN_DEEP} />
                <path d="M62 41 C63 39 66 39 67 41 C66 43 63 43 62 42 Z" fill={SPINE_DARK} fillOpacity={0.6} />
                <g className="eye" style={{ transformOrigin: "78px 50px" }}>
                  <circle cx="78" cy="50" r="2.6" style={{ fill: INK }} />
                  <circle cx="78.8" cy="49.2" r="0.8" style={{ fill: "#fff" }} />
                </g>
                <g className="nose">
                  <circle cx="95" cy="54" r="2.8" style={{ fill: INK }} />
                </g>
              </g>
            </g>
          </svg>
        </Box>
      </Box>
    </Box>
  );
}
