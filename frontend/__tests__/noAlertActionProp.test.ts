import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// Banner buttons go in NoticeAlert's `actions` row at the bottom, not in MUI
// Alert's `action` slot (which sits at the right and squeezes the text). This
// guard keeps one-at-a-time fixes from being needed again.

const SRC = join(__dirname, "..");
const HINT = "use NoticeAlert (frontend/components/shared/NoticeAlert.tsx) and pass the buttons in its `actions` prop instead of MUI Alert's `action`";

function tsxFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...tsxFiles(path));
    else if (name.endsWith(".tsx") && name !== "NoticeAlert.tsx") out.push(path);
  }
  return out;
}

// The opening tag of each <Alert ...> element, read up to its closing ">"
// while skipping over {...} expressions (they may contain > and nested JSX).
function alertOpeningTags(text: string): string[] {
  const tags: string[] = [];
  const re = /<Alert(?=[\s>/])/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text))) {
    let depth = 0;
    let i = m.index + m[0].length;
    for (; i < text.length; i++) {
      const c = text[i];
      if (c === "{") depth++;
      else if (c === "}") depth--;
      else if (c === ">" && depth === 0) break;
    }
    tags.push(text.slice(m.index, i + 1));
  }
  return tags;
}

// Attributes at the top level of the tag only (not inside {...}).
function hasTopLevelAction(tag: string): boolean {
  let depth = 0;
  let top = "";
  for (const c of tag) {
    if (c === "{") depth++;
    else if (c === "}") depth--;
    else if (depth === 0) top += c;
  }
  return /\saction\s*=/.test(top);
}

describe("banners put their buttons in NoticeAlert's actions row", () => {
  it("the checker sees an action prop and ignores actions", () => {
    expect(alertOpeningTags(`<Alert severity="x" action={<Button>a</Button>}>t</Alert>`).map(hasTopLevelAction)).toEqual([true]);
    expect(alertOpeningTags(`<Alert sx={{ a: 1 }}>t</Alert>`).map(hasTopLevelAction)).toEqual([false]);
    expect(alertOpeningTags(`<NoticeAlert actions={<b/>}>t</NoticeAlert>`)).toEqual([]);
  });

  it("no MUI <Alert> in src uses the action prop", () => {
    const bad: string[] = [];
    for (const file of tsxFiles(SRC)) {
      const tags = alertOpeningTags(readFileSync(file, "utf8"));
      if (tags.some(hasTopLevelAction)) bad.push(relative(SRC, file));
    }
    expect(bad, `${bad.join(", ")}: ${HINT}`).toEqual([]);
  });
});
