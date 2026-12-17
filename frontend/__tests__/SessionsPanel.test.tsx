import { describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import type { WorkEntry } from "../../shared/api";
import type { SessionSummary } from "../../shared/types/index";
import SessionsPanel from "../components/work/SessionsPanel";

const session = (over: Partial<SessionSummary> = {}): SessionSummary => ({
  id: "s1",
  title: "A chat",
  updatedAt: Date.now(),
  ...over,
});

const entry = (over: Partial<WorkEntry> = {}): WorkEntry => ({
  kind: "worktree",
  name: "w",
  branch: "llama/w",
  folder: "/tmp/w",
  uncommitted: 0,
  unmerged: 1,
  files: ["a.ts"],
  filesTotal: 1,
  lastCommitSubject: "Do it",
  lastCommitTime: Math.floor(Date.now() / 1000) - 3 * 3600,
  merged: false,
  purpose: "Make the thing",
  source: "abc123",
  ...over,
});

const noop = () => {};

const render = (over: { workEntries?: WorkEntry[]; onNew?: () => void } = {}) =>
  renderToStaticMarkup(
    <SessionsPanel
      sessions={[session()]}
      currentId="s1"
      open
      narrow={false}
      busy={false}
      attention={new Set()}
      inProgress={new Set()}
      onSelect={noop}
      onNew={over.onNew ?? noop}
      onNewNested={noop}
      onDelete={noop}
      onRename={noop}
      onGroup={noop}
      onClose={noop}
      workEntries={over.workEntries}
    />,
  );

describe("SessionsPanel", () => {
  it("shows the work-in-progress section with its count and entries, open by default", () => {
    const html = render({ workEntries: [entry({})] });
    // The header band: the title, then the count of entries as a caption.
    expect(html).toMatch(/Work in progress[\s\S]*?MuiTypography-caption[^>]*>1<\/span>/);
    // The section body renders the entry.
    expect(html).toContain("Make the thing");
    expect(html).toContain("Thread branches (1)");
    expect(html).toContain('href="#/session/abc123"');
    expect(html).not.toContain(">Merge<");
  });

  it("shows the work-in-progress section with no entries", () => {
    const html = render({ workEntries: [] });
    expect(html).toMatch(/Work in progress[\s\S]*?MuiTypography-caption[^>]*>0<\/span>/);
    expect(html).toContain("Nothing is in progress.");
  });

  it("shows the work filter above the work list, defaulting to every bucket", () => {
    const html = render({ workEntries: [entry({}), entry({ kind: "branch", name: "old", branch: "old", purpose: "Old one" })] });
    // The filter select sits in the section, labelled for screen readers…
    expect(html).toContain("Filter work");
    // …and with every bucket of the entries checked, its selection reads All.
    expect(html).toMatch(/Filter work[\s\S]*>All</);
    // Both entries show, each under its own kind's group.
    expect(html).toContain("Make the thing");
    expect(html).toContain("Old one");
  });

  it("renders a section folded in this browser as folded", () => {
    const data = new Map([["wicho:panel-work", "0"]]);
    vi.stubGlobal("localStorage", {
      getItem: (k: string) => data.get(k) ?? null,
      setItem: (k: string, v: string) => void data.set(k, v),
      removeItem: (k: string) => void data.delete(k),
    });
    try {
      const html = render({ workEntries: [entry({})] });
      // The band reads collapsed…
      expect(html).toMatch(/Work in progress[\s\S]*?aria-expanded="false"/);
      // …and the section body is not drawn.
      expect(html).not.toContain("Make the thing");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps the sessions header band as the collapse button, with the new-session button inside it", () => {
    const html = render({ workEntries: [] });
    // The band is the collapse button (it carries the expanded state)…
    expect(html).toMatch(/Sessions[\s\S]*?aria-expanded="true"/);
    // …and the new-session button sits inside it, so its click must be
    // stopped (in the component) before it can reach the band.
    expect(html).toContain('aria-label="New session"');
  });
});
