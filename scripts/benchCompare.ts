// Compares saved bench runs. Groups the files in tmp/bench-results by label and code
// commit and prints the median of each number, so before and after line up.
//
//   npm run bench:compare            (all runs)
//   npm run bench:compare -- <label> (only that label)
import { readdirSync, readFileSync } from "node:fs";

const only = process.argv[2];
const runs = readdirSync("tmp/bench-results")
  .filter((f) => f.endsWith(".json"))
  .map((f) => ({ f, ...JSON.parse(readFileSync(`tmp/bench-results/${f}`, "utf8")) }))
  .filter((r) => !only || r.label === only)
  // Scripted runs (npm run bench:scripted) have no summary block: they are one-token
  // requests with a per-request list, written up in docs/bench/scripted-summary.md.
  .filter((r) => r.summary);

const median = (v: number[]) => {
  const s = [...v].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2) : NaN;
};

const codeOf = (r: any) => {
  const c = r.code;
  return c ? `${c.commit ?? "?"}${c.uncommitted ? "+changes" : ""}` : "not recorded";
};
const range = (v: number[]) => (v.length ? `${Math.min(...v)}-${Math.max(...v)}` : "-");

// One row per saved run, sorted by label then date.
const sorted = [...runs].sort((a, b) => `${a.label}|${a.date}`.localeCompare(`${b.label}|${b.date}`));
const rows = sorted.map((r) => {
  const s = r.summary;
  const cached = s.reused_tokens;
  const fresh = s.fresh_prompt_tokens;
  const sent = cached + fresh;
  const secs = s.wall_ms / 1000;
  return [
    r.label,
    codeOf(r),
    String(sent),
    `${cached} (${sent ? Math.round((cached / sent) * 100) : 0}%)`,
    String(fresh),
    String(s.generated_tokens),
    secs.toFixed(1),
    secs ? (s.generated_tokens / secs).toFixed(1) : "-",
    typeof r.sentThinking === "boolean" ? (r.sentThinking ? "yes" : "no") : "not recorded",
  ];
});
if (rows.length) {
  const head = ["label", "code", "sent", "cached", "fresh", "generated", "wall s", "tok/s", "thinking sent back"];
  const all = [head, ...rows];
  const w = head.map((_, i) => Math.max(...all.map((r) => r[i].length)));
  for (const r of all) console.log(r.map((c, i) => c.padEnd(w[i])).join("  ").trimEnd());
  console.log("");
  const labels = [...new Set(sorted.map((r) => r.label))];
  for (const l of labels) {
    const rs = sorted.filter((r) => r.label === l);
    const sentOf = (r: any) => r.summary.reused_tokens + r.summary.fresh_prompt_tokens;
    const one = (name: string, f: (r: any) => number) => {
      const v = rs.map(f);
      return `${name} median ${median(v)} range ${range(v)}`;
    };
    console.log(`${l} (${rs.length} runs): ${one("sent", sentOf)}; ${one("cached", (r) => r.summary.reused_tokens)}; ${one("fresh", (r) => r.summary.fresh_prompt_tokens)}`);
  }
  console.log("");
}

const groups = new Map<string, any[]>();
for (const r of runs) {
  const c = r.code;
  const code = c ? `${c.commit ?? "?"}${c.uncommitted ? "+changes" : ""}` : "not recorded";
  const key = `${r.label} | code ${code} | ${r.build_info ?? "?"} | ctx ${r.context_size ?? "?"}`;
  groups.set(key, [...(groups.get(key) ?? []), r]);
}
if (!groups.size) console.log("No saved runs found in tmp/bench-results.");
for (const [key, rs] of groups) {
  const m = (k: string) => median(rs.map((r) => r.summary[k]));
  console.log(key);
  console.log(
    `  runs ${rs.length}  fresh ${m("fresh_prompt_tokens")}  reused ${m("reused_tokens")}  generated ${m("generated_tokens")}  wall ${(m("wall_ms") / 1000).toFixed(1)} s`,
  );
}
