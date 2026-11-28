import { useEffect, useState } from "react";
import { Box } from "@mui/material";
import { keyframes } from "@mui/material/styles";
import { CREATURE_HEIGHT, CREATURE_WIDTH } from "../../lib/creatureSize";

// A hedgehog for the empty chat, a sibling of the flamingo and the crab: pale-faced and
// round, with a dome of pale-tipped spines and a big shiny eye, it shuffles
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

// A fixed palette so it reads as a hedgehog on any theme colour: a pale cream face and
// belly with a soft dark outline (so it shows on a white page), brown spines with pale tips.
const SPINE_BASE = "#5a3d2b";
const SPINE = "#7d5a43";
const SPINE_TIP = "#ecdcc8";
const SPINE_EDGE = "#3e2a1e";
const CREAM = "#f3e9de";
const PINK = "#f0a8a4";
const OUTLINE = "#3a2418";
const INK = "#2a1a10";

const SPINE_LIGHT = "#94705a";

// The spine coat is a big dome on an oval around (CX, CY), from behind the ear (30
// degrees, front-top) over the back and down to the rump (about 190 degrees). It is
// built as stacked rows, like shingles: each row is a band whose top edge is a zigzag
// of straight, pointed quills leaning back toward the tail, each quill with a pale tip.
// Inner rows lie on top of outer ones, so only the outer rows' points stick out, and
// every row's points and pale tips show. The bands close along a curve hidden under the
// pale belly, so the belly's top edge is where the spines end.
const CX = 40;
const CY = 50;
const RX = 25;
const RY = 24;
const f = (n: number) => n.toFixed(1);
const onRim = (deg: number, s: number) => {
  const t = (deg * Math.PI) / 180;
  return { x: CX + RX * s * Math.cos(t), y: CY - RY * s * Math.sin(t), t };
};
// The way a quill points at `t`: mostly outward, leaning back toward the tail.
const lean = (t: number) => {
  const dx = 0.8 * Math.cos(t) - 0.5 * Math.sin(t);
  const dy = -0.8 * Math.sin(t) - 0.5 * Math.cos(t);
  const l = Math.hypot(dx, dy);
  return { dx: dx / l, dy: dy / l };
};
// One row: `n` quills of length `len` along the oval scaled by `s`, from angle a0 to a1.
const row = (s: number, a0: number, a1: number, n: number, len: number) => {
  const step = (a1 - a0) / n;
  const first = onRim(a0, s);
  let prev = first;
  const edge = [`M${f(first.x)} ${f(first.y)}`];
  const tips: string[] = [];
  for (let i = 0; i < n; i++) {
    const m = onRim(a0 + step * (i + 0.5), s);
    const { dx, dy } = lean(m.t);
    const peak = { x: m.x + dx * len, y: m.y + dy * len };
    const end = onRim(a0 + step * (i + 1), s);
    edge.push(`L${f(peak.x)} ${f(peak.y)} L${f(end.x)} ${f(end.y)}`);
    const back = (p: { x: number; y: number }) => `${f(peak.x + (p.x - peak.x) * 0.38)} ${f(peak.y + (p.y - peak.y) * 0.38)}`;
    tips.push(`M${f(peak.x)} ${f(peak.y)} L${back(prev)} L${back(end)} Z`);
    prev = end;
  }
  // Down from the rump end, then along under the belly to below the face.
  edge.push(`L${f(prev.x + 1)} 58 C34 58.8 46 57 56 46 Z`);
  return { band: edge.join(" "), tips: tips.join(" ") };
};
// Outer row first; each inner row is smaller, shorter and a shade different so the rows read.
const ROWS = [
  { ...row(1, 30, 192, 15, 8), fill: SPINE_BASE },
  { ...row(0.8, 34, 190, 13, 7.5), fill: SPINE },
  { ...row(0.6, 40, 188, 10, 7), fill: SPINE_LIGHT },
  { ...row(0.4, 50, 185, 7, 6), fill: SPINE },
];

// A stubby leg whose back edge is at x, from under the belly down to the ground, ending
// in a rounded paw that sticks out forward (toward the face); and its two toe creases.
// `g` is where it stands: the ground for the near legs, a little higher for the far ones.
const paw = (x: number, g = 64) =>
  `M${x} 54 L${x} ${g - 2.4} C${x} ${g - 0.7} ${x + 1} ${g} ${x + 2.6} ${g} L${x + 8.6} ${g} C${x + 10.4} ${g} ${x + 10.6} ${g - 2.4} ${x + 8.8} ${g - 2.9} L${x + 7.6} ${g - 3.2} L${x + 7.6} 54 Z`;
const toes = (x: number, g = 64) =>
  `M${x + 6.6} ${g} Q${x + 6.4} ${g - 1.1} ${x + 6.9} ${g - 1.8} M${x + 8.6} ${g} Q${x + 8.4} ${g - 1} ${x + 8.9} ${g - 1.6}`;
// The far legs stand a little higher, as they are further away, and darker.
const FAR_GROUND = 62.6;
const FAR_FUR = "#d6c4b1";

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
        // CREATURE_HEIGHT tall; its bottom edge sits just above the heading, whatever height that wraps to.
        bottom: "calc(100% + 0.75rem)",
        left: 0,
        right: 0,
        height: CREATURE_HEIGHT,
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
            "& .eyeball": { fill: theme.palette.background.paper },
            "& .hit": { pointerEvents: "auto" },
          })}
        >
          {/* Drawn in a 96x64 box standing on y=64, seen from the side, facing right. */}
          <svg viewBox="0 0 96 64" style={{ display: "block", width: CREATURE_WIDTH, height: CREATURE_HEIGHT, overflow: "visible", pointerEvents: "none" }}>
            {/* Four short stubby legs, each ending in a rounded paw that reaches forward with
                two little toe creases at its front. Seen from the side: the near front and
                near back legs stand on the ground, and the far pair, on the other side of
                the body, peek out just behind them, a little higher and darker. Diagonal
                legs step together (near front with far back, near back with far front). */}
            <g className="feet" style={{ transformOrigin: "44px 60px" }}>
              <g stroke={OUTLINE} strokeOpacity={0.55} strokeWidth="0.7" strokeLinejoin="round">
                <g fill={FAR_FUR}>
                  <g className="footB">
                    <path className="hit" onMouseEnter={curlNow} d={paw(53, FAR_GROUND)} />
                    <path d={toes(53, FAR_GROUND)} fill="none" strokeLinecap="round" />
                  </g>
                  <g className="footA">
                    <path d={paw(25, FAR_GROUND)} />
                    <path d={toes(25, FAR_GROUND)} fill="none" strokeLinecap="round" />
                  </g>
                </g>
                <g fill={CREAM}>
                  <g className="footA">
                    <path className="hit" onMouseEnter={curlNow} d={paw(57)} />
                    <path d={toes(57)} fill="none" strokeLinecap="round" />
                  </g>
                  <g className="footB">
                    <path className="hit" onMouseEnter={curlNow} d={paw(29)} />
                    <path d={toes(29)} fill="none" strokeLinecap="round" />
                  </g>
                </g>
              </g>
            </g>
            {/* The body and spines swell into a ball when curled, growing from the ground. */}
            <g className="rock">
              <g className="ball" style={{ transformOrigin: "42px 64px" }}>
                {/* The spines: stacked rows of brown, pale-tipped quills leaning back, from
                    behind the ear over the back and down onto the rump. */}
                <g className="spines" style={{ transformOrigin: "42px 60px" }}>
                  {ROWS.map((r, i) => (
                    <g key={i}>
                      <path
                        className={i === 0 ? "hit" : undefined}
                        onMouseEnter={i === 0 ? curlNow : undefined}
                        d={r.band}
                        fill={r.fill}
                        stroke={SPINE_EDGE}
                        strokeWidth="0.5"
                        strokeLinejoin="round"
                      />
                      <path d={r.tips} fill={SPINE_TIP} />
                    </g>
                  ))}
                </g>
                {/* The pale, fluffy belly in front of the spines' lower edge, rising toward the face. */}
                <path
                  className="hit"
                  onMouseEnter={curlNow}
                  d="M14 57 C22 57 34 57 44 53.5 C51 50.5 55 46 57.5 40 C63 44 66 50 65 54.5 C63.5 58.5 54 60 42 60 C28 60 17 59.5 14 57 Z"
                  fill={CREAM}
                  stroke={OUTLINE}
                  strokeOpacity={0.55}
                  strokeWidth="0.8"
                />
              </g>
              {/* The head: a round pale face with a short pointed snout, a round ear with a
                  pink inside, a big shiny eye, a pink cheek, a small smile and a dark button
                  nose; it nods about the neck. */}
              <g className="head" style={{ transformOrigin: "64px 52px" }}>
                <circle cx="61" cy="31.5" r="4.6" fill={CREAM} stroke={OUTLINE} strokeOpacity={0.55} strokeWidth="0.8" />
                <circle cx="61" cy="31.5" r="2.6" fill={PINK} />
                <path
                  className="hit"
                  onMouseEnter={curlNow}
                  d="M56 36 C60 29 70 28 76 33 C80 36 84 40 87 43.5 C88.5 46 87 48.5 84 49 C80 50 76 53 70 54.5 C63 56 56 52 54 46 C53 42 54 39 56 36 Z"
                  fill={CREAM}
                  stroke={OUTLINE}
                  strokeOpacity={0.55}
                  strokeWidth="0.8"
                />
                <ellipse cx="71" cy="46.5" rx="2.8" ry="1.6" fill={PINK} fillOpacity={0.6} />
                <path d="M79.5 48.2 Q82 50.6 84.8 48.4" fill="none" stroke={INK} strokeWidth="0.8" strokeLinecap="round" />
                <g className="eye" style={{ transformOrigin: "73px 39.5px" }}>
                  <circle cx="73" cy="39.5" r="3.2" style={{ fill: INK }} />
                  <circle cx="74.1" cy="38.3" r="1.1" style={{ fill: "#fff" }} />
                  <circle cx="72.1" cy="40.9" r="0.45" style={{ fill: "#fff" }} />
                </g>
                <g className="nose">
                  <circle cx="87.4" cy="44.2" r="2.6" style={{ fill: INK }} />
                  <circle cx="88.2" cy="43.3" r="0.7" style={{ fill: "#fff" }} fillOpacity={0.7} />
                </g>
              </g>
            </g>
          </svg>
        </Box>
      </Box>
    </Box>
  );
}
