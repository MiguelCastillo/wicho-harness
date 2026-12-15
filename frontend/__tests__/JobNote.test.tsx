import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import JobNote from "../components/work/JobNote";
import type { BackgroundJob } from "../../shared/types/index";

const job = (o: Partial<BackgroundJob> = {}): BackgroundJob => ({
  id: "job-1a2b3c4d",
  command: "npm run test:integration",
  cwd: "/repo",
  status: "done",
  exitCode: 0,
  signal: null,
  startedAt: 1_000,
  endedAt: 126_000,
  owner: { serverId: "s", pid: 1 },
  anchor: "at:2",
  ...o,
});
const render = (j: BackgroundJob) => renderToStaticMarkup(<JobNote job={j} />);

describe("job note", () => {
  it("a job that ended well: the green check, its command, exit code, how long it ran and its id", () => {
    const html = render(job());
    expect(html).toContain("Background job finished");
    expect(html).toContain("MuiSvgIcon-colorSuccess");
    expect(html).toContain("npm run test:integration");
    expect(html).toContain("Exit code 0 · ran 2m 05s · job-1a2b3c4d");
  });

  it("a job that failed: the red error and its exit code", () => {
    const html = render(job({ exitCode: 3, endedAt: 4_500 }));
    expect(html).toContain("Background job failed");
    expect(html).toContain("MuiSvgIcon-colorError");
    expect(html).toContain("Exit code 3 · ran 3.5s");
  });

  it("a stopped job: the amber warning and the signal it was stopped with", () => {
    const html = render(job({ status: "stopped", exitCode: null, signal: "SIGTERM" }));
    expect(html).toContain("Background job stopped");
    expect(html).toContain("MuiSvgIcon-colorWarning");
    expect(html).toContain("Stopped with SIGTERM");
  });

  it("a lost job: the amber warning, why its end isn't known, and no running time", () => {
    const html = render(job({ status: "lost", exitCode: null }));
    expect(html).toContain("Background job lost");
    expect(html).toContain("MuiSvgIcon-colorWarning");
    expect(html).toContain("how it ended isn&#x27;t known");
    expect(html).not.toContain("ran ");
  });
});
