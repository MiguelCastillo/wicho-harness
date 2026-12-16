// @vitest-environment jsdom
import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { ThemeProvider } from "@mui/material";
import type { BackgroundJob } from "../../shared/types/index.ts";
import JobWakeLine from "../components/chat/JobWakeLine";
import { JOB_WAKE_INTRO, jobWakeEntry } from "../../shared/harness/index.ts";
import { theme } from "../lib/theme";

const T0 = Date.UTC(2026, 0, 1, 12, 0, 0);

const job = (over: Partial<BackgroundJob>): BackgroundJob => ({
  id: "job-a",
  command: "npm test",
  cwd: "/repo",
  status: "done",
  exitCode: 0,
  signal: null,
  startedAt: T0,
  endedAt: T0 + 1,
  owner: { serverId: "srv", pid: 1 },
  ...over,
});

const render = (entry: string) => renderToStaticMarkup(<ThemeProvider theme={theme}><JobWakeLine entry={entry} /></ThemeProvider>);

describe("job wake line", () => {
  it("names the ended job, how it ended and its note, and leaves out the entry's intro and output tail", () => {
    const markup = render(jobWakeEntry(job({ tail: "12 passed\ndone", whenDone: "rebuild the page" })));
    expect(markup).toContain("job-a");
    expect(markup).toContain("ended, exit code 0");
    expect(markup).toContain("When done: rebuild the page");
    // Not the entry itself: no intro line, no output tail, no user-bubble card.
    expect(markup).not.toContain(JOB_WAKE_INTRO);
    expect(markup).not.toContain("12 passed");
    expect(markup).not.toContain("Last lines");
    expect(markup).not.toContain("MuiPaper-root");
    expect(markup).toContain("data-job-wake");
  });

  it("holds no note line when the entry carries none", () => {
    const markup = render(jobWakeEntry(job({ status: "lost", exitCode: null })));
    expect(markup).toContain("job-a");
    expect(markup).not.toContain("When done:");
  });

  it("says only that a job ended when the entry doesn't parse", () => {
    const markup = render(`${JOB_WAKE_INTRO}\nnonsense`);
    expect(markup).toContain("A background job you started in this chat has ended.");
    expect(markup).not.toContain("nonsense");
    expect(markup).toContain("data-job-wake");
  });
});