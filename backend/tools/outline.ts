// A short outline a tool supplies with its result. It is saved on the tool's
// message; if the result is later left out of a request (shared/harness/
// toolResults.ts), the note that takes its place carries the outline, so the
// model knows what it held and can ask for the part it needs. Each tool builds
// its own here; the harness only prints what it is given.

// Bounded: the outline must stay far smaller than the result it stands for.
export const MAX_OUTLINE_CHARS = 700;
const MAX_DECLARATIONS = 30;
export const MAX_OUTLINE_FILES = 10;
const MAX_FIRST_LINE_CHARS = 100;

const clipTo = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1)}…` : text);

// A declaration at the start of a line, in the forms most code and notes use:
// `export const name`, `function name`, `class Name`, `def name`, `fn name`,
// `func name`, and markdown headings.
const DECLARATION =
  /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(function\*?|class|interface|type|enum|const|let|var|def|fn|func|struct|trait|impl)\s+([A-Za-z_$][\w$]*)/;
const HEADING = /^(#{1,6})\s+(\S.*)$/;

// For read_file: the first line, then the names and line numbers of the
// declarations in the lines that were read (`firstLine` is the number of the
// first of them, so the numbers are the file's own). Declarations are listed
// while they fit; the rest are counted. Undefined when there is nothing to say.
export function fileOutline(lines: string[], firstLine: number): string | undefined {
  if (lines.length === 0) return undefined;
  const labels: string[] = [];
  lines.forEach((line, i) => {
    const d = DECLARATION.exec(line);
    const h = d ? null : HEADING.exec(line);
    if (d) labels.push(`${d[2]} (${d[1]}, line ${firstLine + i})`);
    else if (h) labels.push(`${h[1]} ${clipTo(h[2].trim(), 60)} (line ${firstLine + i})`);
  });
  const first = `First line: ${clipTo(lines[0].trim(), MAX_FIRST_LINE_CHARS)}`;
  if (labels.length === 0) return first;
  const head = `${first}. Declarations: `;
  const room = MAX_OUTLINE_CHARS - head.length - 20; // 20: room for "; and N more"
  const listed: string[] = [];
  let used = 0;
  for (const label of labels.slice(0, MAX_DECLARATIONS)) {
    if (used + label.length + 2 > room) break;
    listed.push(label);
    used += label.length + 2;
  }
  const more = labels.length - listed.length;
  return `${head}${listed.join("; ")}${more ? `; and ${more} more` : ""}`;
}

// For grep: how many matches in how many files, and which files (each with
// its count), the first MAX_OUTLINE_FILES of them.
export function matchOutline(totals: { matches: number; files: number }, perFile: { file: string; count: number }[]): string | undefined {
  if (totals.matches === 0) return undefined;
  const word = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;
  const list = perFile.slice(0, MAX_OUTLINE_FILES).map((f) => `${f.file} (${f.count})`);
  const more = totals.files > list.length ? `; and ${totals.files - list.length} more files` : "";
  return clipTo(`${word(totals.matches, "match", "matches")} in ${word(totals.files, "file", "files")}: ${list.join("; ")}${more}`, MAX_OUTLINE_CHARS);
}
