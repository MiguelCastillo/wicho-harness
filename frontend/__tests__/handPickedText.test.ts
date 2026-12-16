import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The app's text standard: fonts and sizes are decided once, in the theme's
// text roles (frontend/lib/theme.ts), and drawn with the shared role components
// (frontend/components/shared/TextRoles.tsx). Nothing else hand-writes a
// monospace font, a font family or a font size; a card picks a role instead.
// Places that did so before the standard sit on TO_MIGRATE with their current
// count. The count may only go down: when you move one onto a role, lower its
// number (remove the file at zero). A file not on the list must have none.

const SRC = join(__dirname, "..");
const HINT =
  "use a text role instead of a hand-written font or size: CardMainLine, CardDetail, Code or CodeBlock " +
  "(frontend/components/shared/TextRoles.tsx), or a theme variant; for an icon, its fontSize prop " +
  "(small, medium, large or inherit). See docs/guide.md, Styling";

// Where fonts and sizes are allowed to be written by hand.
const ALLOWED = new Set([
  // The theme defines the roles.
  "lib/theme.ts",
  // The shared role components draw them.
  "components/shared/TextRoles.tsx",
  // The empty-chat drawings: SVG text sized in the drawing's own coordinates,
  // an approved px exception (AGENTS.md, Styling).
  "components/emptyChat/EmptyChatOwl.tsx",
  "components/emptyChat/EmptyChatRobot.tsx",
]);

// Hand-written fonts and sizes from before the text standard, by file, with
// how many each has. Lower a number when you migrate one; never raise it.
const TO_MIGRATE: Record<string, number> = {
  "components/chat/Chat.tsx": 12,
  "components/chat/ChatUsageButton.tsx": 1,
  "components/chat/FolderChip.tsx": 2,
  "components/chat/MarkdownRenderer.tsx": 12,
  "components/chat/Welcome.tsx": 1,
  "components/models/AnthropicModels.tsx": 1,
  "components/models/ModelBadgeIcons.tsx": 1,
  "components/models/ModelsSection.tsx": 3,
  "components/models/QuantDrawer.tsx": 2,
  "components/plan/PlanStepRow.tsx": 1,
  "components/plan/StatusMark.tsx": 1,
  "components/settings/DangerousCommandsSection.tsx": 3,
  "components/settings/PairedSessionsSection.tsx": 2,
  "components/settings/PersonaPicker.tsx": 1,
  "components/settings/Settings.tsx": 3,
  "components/settings/ToolsSection.tsx": 1,
  "components/settings/UnpairedPairing.tsx": 1,
  "components/shared/ChoiceToggle.tsx": 1,
  "components/shared/Panel.tsx": 1,
  "components/work/JobsPanel.tsx": 1,
  "components/work/SessionsPanel.tsx": 1,
  "components/work/ThreadNote.tsx": 1,
  "lib/stepFormat.ts": 1,
};

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) out.push(path);
  }
  return out;
}

// Comments may talk about fonts; only code counts.
function withoutComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

// MUI's icon sizes, which come from the theme, and "inherit", which picks nothing.
const THEME_VALUE = /^["'](small|medium|large|inherit)["']$/;

// How many fonts and sizes a file writes by hand:
// - a font family or font shorthand set as a style key or prop (`fontFamily:`,
//   `fontFamily=`, `font:`), unless it is "inherit";
// - the word monospace in a string anywhere else (a font stack kept in a const);
// - a font size set as a style key (`fontSize:`), unless "inherit";
// - a font size prop given a literal value (`fontSize="12"`), unless it is one
//   of MUI's icon sizes. Reading a size (`style.fontSize`) and passing a
//   variable through (`fontSize={fontSize}`) don't count.
export function countHandPicked(text: string): number {
  let count = 0;
  for (const line of withoutComments(text).split("\n")) {
    const fonts = [...line.matchAll(/(?<![.\w])(fontFamily|font)\s*[:=]\s*(\{?\s*("[^"]*"|'[^']*'|[^,}\s]+))/g)].filter(
      (m) => !/^\{?\s*["']inherit["']$/.test(m[2]),
    );
    count += fonts.length;
    if (fonts.length === 0) count += (line.match(/["'`][^"'`]*monospace/g) ?? []).length;
    for (const m of line.matchAll(/(?<![.\w])fontSize\s*(:|=)\s*(\{?\s*("[^"]*"|'[^']*'|[^,}\s)]+))/g)) {
      const value = m[2].replace(/^\{\s*/, "");
      if (THEME_VALUE.test(value)) continue;
      if (m[1] === "=" && !/^["'\d]/.test(value)) continue;
      count++;
    }
  }
  return count;
}

describe("fonts and sizes come from the text roles", () => {
  it("the counter sees hand-written fonts and sizes and ignores the theme's", () => {
    expect(countHandPicked(`<Typography sx={{ fontFamily: "monospace" }}>`)).toBe(1);
    expect(countHandPicked(`sx={{ fontFamily: isPath ? "monospace" : undefined }}`)).toBe(1);
    expect(countHandPicked(`const CODE = 'ui-monospace, Menlo, monospace';`)).toBe(1);
    expect(countHandPicked(`style: { fontFamily: CODE_FONT, fontSize: "0.85em" }`)).toBe(2);
    expect(countHandPicked(`<Icon sx={{ fontSize: "1rem" }} />`)).toBe(1);
    expect(countHandPicked(`fontSize: { xs: "2rem", sm: "3rem" },`)).toBe(1);
    expect(countHandPicked(`<text fontSize="12" fontFamily="inherit">`)).toBe(1);
    expect(countHandPicked(`<CloseIcon fontSize="small" /> <MoreIcon fontSize="inherit" />`)).toBe(0);
    expect(countHandPicked(`<Icon {...props} fontSize={fontSize} />`)).toBe(0);
    expect(countHandPicked(`function F({ fontSize = "medium" }) {}`)).toBe(0);
    expect(countHandPicked(`parseFloat(getComputedStyle(el).fontSize); t.typography.body1.fontSize`)).toBe(0);
    expect(countHandPicked(`sx={{ font: "inherit" }}`)).toBe(0);
    expect(countHandPicked(`// a monospace path, fontSize: "1rem"\n/* fontFamily: "x" */`)).toBe(0);
    expect(countHandPicked(`<Typography variant="code">{id}</Typography>`)).toBe(0);
  });

  it("only the theme, the role components and the to-migrate list write fonts or sizes", () => {
    const found: Record<string, number> = {};
    for (const file of sourceFiles(SRC)) {
      const rel = relative(SRC, file).split("\\").join("/");
      if (ALLOWED.has(rel)) continue;
      const n = countHandPicked(readFileSync(file, "utf8"));
      if (n > 0) found[rel] = n;
    }
    const problems: string[] = [];
    for (const [file, n] of Object.entries(found)) {
      const listed = TO_MIGRATE[file] ?? 0;
      if (n > listed) problems.push(`${file}: ${n} hand-written font or size (allowed ${listed}): ${HINT}`);
      else if (n < listed) problems.push(`${file}: down to ${n}, lower its TO_MIGRATE count from ${listed} to ${n}`);
    }
    for (const [file, listed] of Object.entries(TO_MIGRATE)) {
      if (!(file in found)) problems.push(`${file}: none left (or gone), remove it from TO_MIGRATE (was ${listed})`);
    }
    expect(problems, `found: ${JSON.stringify(found)}`).toEqual([]);
  });
});
