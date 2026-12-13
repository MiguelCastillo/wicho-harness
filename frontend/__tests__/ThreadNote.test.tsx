import { describe, expect, it } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import ThreadNote from "../components/work/ThreadNote";
import { runningStep, type NoteView } from "../../shared/harness/index";
import type { PlanStep } from "../../shared/types/index";

const render = (view: NoteView) => renderToStaticMarkup(<ThreadNote summary="Fix it" view={view} onOpen={() => {}} />);

describe("thread note heading and icon", () => {
  it("done but not committed: its own heading, the amber warning icon, no error icon", () => {
    const html = render({ running: false, status: "uncommitted", report: "Trouble: 2 files not committed." });
    expect(html).toContain("Done in a thread, not committed");
    expect(html).toContain('aria-label="Done, not committed"');
    expect(html).toContain("MuiSvgIcon-colorWarning");
    expect(html).not.toContain("MuiSvgIcon-colorError");
    expect(html).not.toContain('aria-label="Failed"');
    expect(html).not.toContain("Failed in a thread");
    // The whole report shows, so the uncommitted-files line is seen.
    expect(html).toContain("2 files not committed");
  });

  it("failed keeps the red error icon and its heading", () => {
    const html = render({ running: false, status: "failed" });
    expect(html).toContain("Failed in a thread");
    expect(html).toContain('aria-label="Failed"');
    expect(html).toContain("MuiSvgIcon-colorError");
  });

  it("done keeps the green check", () => {
    const html = render({ running: false, status: "done" });
    expect(html).toContain('aria-label="Done"');
    expect(html).toContain("MuiSvgIcon-colorSuccess");
  });
});

describe("thread note step in progress", () => {
  it("shows the running step, numbered, under the summary while the thread runs", () => {
    const html = renderToStaticMarkup(
      <ThreadNote summary="Fix it" view={{ running: true, status: undefined }} onOpen={() => {}} step={{ number: 3, total: 7, text: "Make the note spin" }} />,
    );
    expect(html).toContain("Step 3 of 7: Make the note spin");
  });

  it("shows the step's tidied line from the session plan, numbered, not its raw text", () => {
    const plan: PlanStep[] = [
      { id: "s1", text: "Read the logs", status: "done" },
      { id: "s2", text: "Make the note keep\n  spinning while\n  the step runs", status: "running" },
    ];
    const html = renderToStaticMarkup(
      <ThreadNote summary="Fix it" view={{ running: true, status: undefined }} onOpen={() => {}} step={runningStep(plan)!} />,
    );
    expect(html).toContain("Step 2 of 2: Make the note keep spinning while the step runs");
    expect(html).not.toContain("keep\n");
  });

  it("draws nothing for the step once the run ends, or when it is unknown", () => {
    const stopped = renderToStaticMarkup(
      <ThreadNote summary="Fix it" view={{ running: false, status: "done" }} onOpen={() => {}} step={{ number: 3, total: 7, text: "Make the note spin" }} />,
    );
    expect(stopped).not.toContain("Step ");
    const unknown = renderToStaticMarkup(<ThreadNote summary="Fix it" view={{ running: true, status: undefined }} onOpen={() => {}} />);
    expect(unknown).not.toContain("Step ");
  });
});
