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
});
