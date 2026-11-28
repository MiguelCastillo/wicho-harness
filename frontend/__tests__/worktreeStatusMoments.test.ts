import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The per-chat worktree check (getWorktreeStatuses) makes about five git calls
// per worktree and has no server cache. In Chat.tsx it is asked at two moments
// only: when the thread notes show or a thread's status changes, and when this
// chat's own run stops. Both are effects with a dependency list. This guard
// keeps it tied to such moments: never on a timer, never in an effect that
// runs on every render, and a new call site has to be added here on purpose.

const text = readFileSync(join(__dirname, "..", "components/chat/Chat.tsx"), "utf8");
const HINT = "ask getWorktreeStatuses only from a useEffect with a dependency list, tied to a specific change (see AGENTS.md, work list and worktree checks)";

// Each call site, with the useEffect that holds it: from its "useEffect(" to the
// closing "}, [deps]);" of that effect (or "}, );" / "});" when there is no list).
function effects(): { body: string; hasDeps: boolean }[] {
  const out: { body: string; hasDeps: boolean }[] = [];
  const calls = [...text.matchAll(/getWorktreeStatuses\(/g)].map((m) => m.index!);
  for (const at of calls) {
    const start = text.lastIndexOf("useEffect(", at);
    if (start < 0) {
      out.push({ body: text.slice(Math.max(0, at - 200), at + 200), hasDeps: false });
      continue;
    }
    const rest = text.slice(start);
    const end = rest.search(/\n {2}\}(?:, \[[^\]]*\])?\);/);
    const closing = rest.slice(end).match(/^\n {2}\}(, \[[^\]]*\])?\);/);
    out.push({ body: rest.slice(0, end + (closing?.[0].length ?? 0)), hasDeps: !!closing?.[1] });
  }
  return out;
}

describe("the per-chat worktree check stays tied to specific moments", () => {
  const sites = effects().filter((s) => !/^\s*getWorktreeStatuses,\s*$/m.test(s.body));

  it("Chat.tsx asks at exactly the two known places", () => {
    const calls = [...text.matchAll(/getWorktreeStatuses\(/g)].length;
    expect(calls, `a new call site: add it here with a reason. ${HINT}`).toBe(2);
  });

  it("each call sits inside a useEffect that has a dependency list", () => {
    for (const s of sites) expect(s.hasDeps, HINT).toBe(true);
  });

  it("no call sits in an effect that also starts a timer", () => {
    for (const s of sites) expect(s.body, HINT).not.toMatch(/setInterval|setTimeout/);
  });

  it("Chat.tsx has no setInterval that reaches getWorktreeStatuses", () => {
    for (const m of text.matchAll(/setInterval\(/g)) {
      const near = text.slice(m.index!, m.index! + 600);
      expect(near, HINT).not.toMatch(/getWorktreeStatuses/);
    }
  });
});
