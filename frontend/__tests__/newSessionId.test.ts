import { describe, expect, it } from "vitest";
import { reuseOrNew } from "../state/newSessionId";

// Pressing "New session" reuses the last unsent new chat's id, so the box
// brings back its draft. This walks the presses one at a time, the way the
// page does: the id a press opens is the one the next press remembers.

// What the server's list says about a remembered id: undefined when the
// server has never answered for it (not in the list yet), or its row.
const rowFor = (rows: Record<string, { draft?: string | null } | undefined>, id: string) =>
  rows[id] === undefined ? undefined : { id, title: "New session", updatedAt: 1, ...rows[id] };

describe("pressing New session", () => {
  it("twice without a server answer reuses the same id", () => {
    const first = reuseOrNew("", undefined, "a");
    const second = reuseOrNew(first, undefined, "b");
    expect(second).toBe(first);
    expect(second).toBe("a");
  });

  it("a remembered chat with a draft in its row is reused", () => {
    const rows = { n1: { draft: "typed text" } };
    const second = reuseOrNew("n1", rowFor(rows, "n1"), "b");
    expect(second).toBe("n1");
  });

  it("a remembered chat with no draft has messages, so the press starts fresh", () => {
    const rows = { n1: { draft: null } };
    const second = reuseOrNew("n1", rowFor(rows, "n1"), "b");
    expect(second).toBe("b");
  });

  it("a remembered id with no row yet is reused, since the server hasn't said", () => {
    // The list hasn't answered for it (no row): missing information never
    // removes the reuse, and a deletion is cleared from the key itself
    // (clearLastNewId in the chat), so it never reaches here as a stale id.
    const second = reuseOrNew("n1", rowFor({}, "n1"), "b");
    expect(second).toBe("n1");
  });

  it("after the chat has messages, the next press starts a fresh one", () => {
    const sent = { n1: { draft: null } };
    const second = reuseOrNew("n1", rowFor(sent, "n1"), "b");
    const third = reuseOrNew(second, rowFor({ [second]: { draft: null } }, second), "c");
    expect(third).toBe("c");
  });
});