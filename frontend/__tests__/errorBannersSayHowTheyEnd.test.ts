import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";
import { emptyChatErrors, setGlobal, setSession } from "../state/chatErrors";

// Every error banner says how it ends: transient ones recheck and clear
// themselves, the others can be dismissed, and the kind is set where the error
// is made (AGENTS.md, "Every error banner says how it ends"). This guard keeps
// the chat from going back to a bare red alert with free text and no way out,
// and keeps an error entry from being made without a kind.

const SRC = join(__dirname, "..");
const HINT =
  "draw the error with ErrorBanner (frontend/components/chat/ErrorBanner.tsx) and make every entry with a kind (frontend/state/chatErrors.ts)";

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    if (name === "__tests__" || name === "node_modules") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) out.push(...sourceFiles(path));
    else if (/\.tsx?$/.test(name)) out.push(path);
  }
  return out;
}

// A bare MUI alert whose whole content is the error state: <Alert ...>{error}</Alert>
const BARE_ERROR_ALERT = /<Alert\b[^>]*>\s*\{\s*error\s*\}\s*<\/Alert>/;
// An error entry written as an object: { message: ... } up to its closing brace.
const ENTRY_LITERAL = /\{\s*message\s*[:,][^{}]*\}/g;
// Where entries are made: the chat screen and the state folder. Other files use
// `message` for chat messages and the like, which are not error entries.
const isEntryMaker = (file: string) => /components\/chat\/Chat\.tsx$|\/state\/[^/]+\.ts$/.test(file);

describe("error banners say how they end", () => {
  const chat = readFileSync(join(SRC, "components/chat/Chat.tsx"), "utf8");

  it("the checker sees a bare error alert and ignores the banner", () => {
    expect(BARE_ERROR_ALERT.test(`<Alert severity="error">{error}</Alert>`)).toBe(true);
    expect(BARE_ERROR_ALERT.test(`<Alert severity="error">\n  {error}\n</Alert>`)).toBe(true);
    expect(BARE_ERROR_ALERT.test(`<ErrorBanner error={error} />`)).toBe(false);
    expect(BARE_ERROR_ALERT.test(`<Alert severity="warning">{folderNotice}</Alert>`)).toBe(false);
  });

  it("Chat.tsx draws the error state with ErrorBanner, not a bare <Alert>", () => {
    expect(BARE_ERROR_ALERT.test(chat), HINT).toBe(false);
    expect(/<Alert\b[^>]*severity="error"/.test(chat), HINT).toBe(false);
    expect(chat, HINT).toContain("<ErrorBanner");
  });

  it("every error entry written in the page code names its kind", () => {
    const bad: string[] = [];
    for (const file of sourceFiles(SRC).filter(isEntryMaker)) {
      for (const literal of readFileSync(file, "utf8").match(ENTRY_LITERAL) ?? []) {
        if (!/\bkind\b/.test(literal)) bad.push(`${relative(SRC, file)}: ${literal.slice(0, 60)}`);
      }
    }
    expect(bad, `${bad.join("; ")}: ${HINT}`).toEqual([]);
  });

  it("the state functions refuse an entry without a kind (checked by the type check)", () => {
    // These lines must stay type errors: `npx tsc --noEmit -p .` fails if one
    // compiles. At run time they only prove the calls don't throw.
    // @ts-expect-error a message alone has no kind
    setGlobal(emptyChatErrors, { message: "x" });
    // @ts-expect-error a bare string has no kind
    setGlobal(emptyChatErrors, "x");
    // @ts-expect-error a message alone has no kind
    setSession(emptyChatErrors, "s", { message: "x" });
    // @ts-expect-error a kind must be one of the two
    setGlobal(emptyChatErrors, { message: "x", kind: "other" });
  });
});
