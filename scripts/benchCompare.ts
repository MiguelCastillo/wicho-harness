// Compares saved bench runs. Groups the files in bench-results by label and code
// commit and prints the median of each number, so before and after line up.
//
//   npm run bench:compare            (all runs)
//   npm run bench:compare -- <label> (only that label)
import { readdirSync, readFileSync } from "node:fs";

const only = process.argv[2];
const runs = readdirSync("bench-results")
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ f, ...JSON.parse(readFileSync(`bench-results/${f}`, "utf8")) }))
  .filter((r) => !only || r.label === only);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

const groups = new Map<string, any[]>();
for (const r of runs) {
  const c = r.code;
  const code = c ? `${c.commit ?? "?"}${c.uncommitted ? "+changes" : ""}` : "not recorded";
  const key = `${r.label} | code ${code} | ${r.build_info ?? "?"} | ctx ${r.context_size ?? "?"}`;
  groups.set(key, [...(groups.get(key) ?? []), r]);
}
if (!groups.size) console.log("No saved runs found in bench-results.");
for (const [key, rs] of groups) {
  const m = (k: string) => median(rs.map((r) => r.summary[k]));
  console.log(key);
  console.log(
    `  runs ${rs.length}  fresh ${m("fresh_prompt_tokens")}  reused ${m("reused_tokens")}  generated ${m("generated_tokens")}  wall ${(m("wall_ms") / 1000).toFixed(1)} s`,
  );
}
