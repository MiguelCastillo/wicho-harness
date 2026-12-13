import { describe, expect, it } from "vitest";
import BuildOutlinedIcon from "@mui/icons-material/BuildOutlined";
import SearchOutlinedIcon from "@mui/icons-material/SearchOutlined";
import TerminalOutlinedIcon from "@mui/icons-material/TerminalOutlined";
import EditOutlinedIcon from "@mui/icons-material/EditOutlined";
import ChecklistOutlinedIcon from "@mui/icons-material/ChecklistOutlined";
import { toolCallIcon } from "../lib/toolCallIcon";

describe("toolCallIcon", () => {
  it("gives a known tool the icon for its job", () => {
    expect(toolCallIcon("grep")).toBe(SearchOutlinedIcon);
    expect(toolCallIcon("find_files")).toBe(SearchOutlinedIcon);
    expect(toolCallIcon("run_command")).toBe(TerminalOutlinedIcon);
    expect(toolCallIcon("edit_file")).toBe(EditOutlinedIcon);
    expect(toolCallIcon("create_plan")).toBe(ChecklistOutlinedIcon);
  });

  it("gives an unknown tool the wrench", () => {
    expect(toolCallIcon("some_future_tool")).toBe(BuildOutlinedIcon);
    expect(toolCallIcon("")).toBe(BuildOutlinedIcon);
    expect(toolCallIcon("toString")).toBe(BuildOutlinedIcon);
  });
});
