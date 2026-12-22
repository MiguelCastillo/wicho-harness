import { describe, expect, it } from "vitest";
import type { ToolCall } from "../../shared/types/index";
import { toolCallTitle } from "../lib/toolCallTitle";

const call = (name: string, args: string): ToolCall => ({ id: "1", name, arguments: args });

describe("toolCallTitle", () => {
  it("names the skill a load_skill call opens", () => {
    expect(toolCallTitle(call("load_skill", '{"name":"commit-message"}'))).toBe("load_skill commit-message");
  });

  it("shows just the tool name when load_skill has no readable name yet", () => {
    expect(toolCallTitle(call("load_skill", ""))).toBe("load_skill");
    expect(toolCallTitle(call("load_skill", '{"na'))).toBe("load_skill");
  });

  it("still shows a path for read_file", () => {
    expect(toolCallTitle(call("read_file", '{"path":"a.ts"}'))).toBe("read_file a.ts");
  });

  // A plan step's answer is a tool call drawn as its row, never as chat text:
  // the row's title says the call's fixed fields in words.
  it("says a verdict's two answers apart", () => {
    const v = (right: boolean, now: boolean) =>
      toolCallTitle(call("report_step_verdict", JSON.stringify({ check_was_right: right, step_done_now: now, reason: "r" })));
    expect(v(true, true)).toBe("report_step_verdict check was right, step done now");
    expect(v(false, true)).toBe("report_step_verdict check was wrong, step done now");
    expect(v(true, false)).toBe("report_step_verdict check was right, step not done now");
  });

  it("shows the check's result and what is missing", () => {
    expect(toolCallTitle(call("report_step_check", '{"done":true,"reason":"r"}'))).toBe("report_step_check done");
    expect(toolCallTitle(call("report_step_check", '{"done":false,"missing":"no test","reason":"r"}'))).toBe(
      "report_step_check not done: no test",
    );
  });

  it("shows the question a blocked step asks", () => {
    expect(toolCallTitle(call("ask_step_question", '{"question":"Stash or discard the edit?"}'))).toBe(
      "ask_step_question Stash or discard the edit?",
    );
  });

  it("says how a step reported it ended, with a blocked step's question", () => {
    expect(toolCallTitle(call("report_step_result", '{"finished":true}'))).toBe("report_step_result finished");
    expect(toolCallTitle(call("report_step_result", '{"finished":false,"question":"Merge steps 2 and 3?"}'))).toBe(
      "report_step_result blocked: Merge steps 2 and 3?",
    );
    expect(toolCallTitle(call("report_step_result", '{"finished":false}'))).toBe("report_step_result blocked");
  });

  it("leaves out answer fields that aren't there or aren't the right type", () => {
    expect(toolCallTitle(call("report_step_result", '{"finished":"yes"}'))).toBe("report_step_result");
    expect(toolCallTitle(call("report_step_verdict", '{"check_was_right":"yes"}'))).toBe("report_step_verdict");
    expect(toolCallTitle(call("report_step_check", "{}"))).toBe("report_step_check");
    expect(toolCallTitle(call("ask_step_question", '{"question":3}'))).toBe("ask_step_question");
    expect(toolCallTitle(call("ask_step_question", "null"))).toBe("ask_step_question");
  });
});
