// Read-only disk tools, limited to the files and folders attached to the chat
// the call came from, plus the route chat uses to check an attachment.
//
// Every path the model sends goes through resolveAllowed(), which checks it
// against the reachable roots (the working directory and the attachments)
// after resolving symlinks and "../", so neither can
// reach outside. A path outside isn't refused outright: it throws
// AccessNeeded, and chat asks the user whether to attach it, or, if nothing
// is there, to point to the right file or folder. Walks for
// find_files and grep skip symlinks, so they never leave what's attached.

import { execFile } from "../io/exec.ts";
import type { Dirent } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { dataDir, oldConfigDir, oldDataDir } from "../platform/dataDir.ts";
import { HttpError, type Route, readJson, sendJson } from "../api/http.ts";
import { markRead } from "./reads.ts";
import { MAX_OUTLINE_FILES, fileOutline, matchOutline } from "./outline.ts";
import { KEYS_FILE, SECRET_KEY_FILE } from "../platform/secrets.ts";
import { SETTINGS_FILE } from "../sessions/store.ts";
import {
  AccessNeeded,
  type AttachmentTarget,
  LocateNeeded,
  type ToolContext,
  ToolError,
  type ToolSpec,
  fn,
  reachableRoots,
  textFact,
} from "./toolkit.ts";

// What path checks need from a tool call: where relative paths start, and
// what else is reachable.
type Scope = Pick<ToolContext, "workingDir" | "attachments">;

const MAX_LIST_ENTRIES = 300;
const MAX_READ_FILE_BYTES = 5 * 1024 * 1024;
// The most lines one read_file call returns, and how many it returns when the
// model gives no max_lines. A larger max_lines is cut to this (the result then
// says how to continue). The tool's text quotes this number to the model.
export const READ_LINE_LIMIT = 2000;
const MAX_OUTPUT_CHARS = 100_000;
const MAX_RESULTS = 50;
const MAX_WALK_FILES = 5000;
const MAX_GREP_FILE_BYTES = 1024 * 1024;
// Long lines (minified code) are cut before matching so one bad regex can't
// stall the server on them.
const MAX_GREP_LINE_CHARS = 1000;
const SKIP_DIRS = new Set([".git", "node_modules"]);

const expandHome = (p: string) => (p === "~" || p.startsWith("~/") ? path.join(os.homedir(), p.slice(1)) : p);

export const sessionsDir = path.join(dataDir(), "sessions");

export const isInside = (child: string, root: string) =>
  child === root || child.startsWith(root.endsWith(path.sep) ? root : root + path.sep);

// The one place the model may work with no access prompt and no change
// approval: a worktree, <data folder>/sessions/<id>/worktrees/. The rest of a
// session's folder (its chat file and plans), the data folder and everything else
// stay behind the normal prompts, so the model can't rewrite its own history.
//
// `real` is a path with symlinks already resolved (by resolveAllowed or
// resolveWritable), so a link in a worktree that points at the chat file
// resolves outside and doesn't count. The sessions folder is also checked by
// its real path, in case the data folder is itself reached by a link.
export async function inSessionWorktrees(real: string): Promise<boolean> {
  for (const root of [sessionsDir, await realpath(sessionsDir).catch(() => sessionsDir)]) {
    if (!isInside(real, root)) continue;
    const [id, folder] = path.relative(root, real).split(path.sep);
    if (id && folder === "worktrees") return true;
  }
  return false;
}

// settings.json, the encrypted .keys and the key that unlocks them are about
// API keys, so no tool may read them even inside an attached folder.
// The old folder names are links to the new ones, so a path written with the old
// name (not yet resolved) must be refused too.
const settingsPaths = () => [
  SETTINGS_FILE,
  KEYS_FILE,
  SECRET_KEY_FILE,
  path.join(oldDataDir(), "settings.json"),
  path.join(oldDataDir(), ".keys"),
  path.join(oldConfigDir(), "secret.key"),
];
export const isSettingsFile = (p: string) => settingsPaths().some((f) => p.startsWith(f));

// The path the model sent, made absolute: ~ expanded, "../" resolved.
// Relative paths start in the chat's working directory and nowhere else: an
// attached folder is reachable, but never the place a bare name means.
export async function toAbsolute(scope: Scope, raw: unknown): Promise<{ given: string; abs: string }> {
  const given = expandHome(String(raw ?? "").trim());
  if (!given) throw new ToolError("path is required");
  if (path.isAbsolute(given)) return { given, abs: path.resolve(given) };
  if (scope.workingDir) return { given, abs: path.resolve(scope.workingDir, given) };
  const roots = reachableRoots(scope);
  throw new ToolError(roots.length ? `Use an absolute path inside one of: ${roots.join(", ")}` : "Use an absolute path");
}

// Throws AccessNeeded for the attachment that would cover `real`.
export async function needAccess(real: string): Promise<never> {
  const target = await resolveAttachment(real).catch((e) => {
    throw new ToolError(e.message);
  });
  throw new AccessNeeded(target);
}

// A path with every symlink resolved, which may not exist: its nearest existing
// folder is resolved and the names that are missing are put back on the end
// (`missing` is empty when the path exists). Attached folders are kept by their
// real name (/private/tmp), so a path named through a link (/tmp/x) has to be
// compared by its real name too. Throws what realpath throws, except that a
// missing name is what it works around: ENOTDIR (part of the path is a file)
// is passed on for the caller to word.
export async function realWithMissing(abs: string): Promise<{ real: string; missing: string[] }> {
  const missing: string[] = [];
  let existing = abs;
  for (;;) {
    try {
      return { real: await realpath(existing), missing };
    } catch (e: any) {
      if (e.code !== "ENOENT") throw e;
      missing.unshift(path.basename(existing));
      existing = path.dirname(existing);
    }
  }
}

export async function resolveAllowed(scope: Scope, raw: unknown): Promise<string> {
  const roots = reachableRoots(scope);
  const { given, abs } = await toAbsolute(scope, raw);
  let real: string;
  try {
    real = await realpath(abs);
  } catch (e: any) {
    if (e.code !== "ENOENT" && e.code !== "ENOTDIR") throw e;
    // Where the missing path would be, by real names; otherwise allowing a
    // folder never covers a file named through a link and the same ask returns.
    const found = e.code === "ENOENT" ? await realWithMissing(abs).catch(() => null) : null;
    const where = found ? path.join(found.real, ...found.missing) : abs;
    if (!roots.some((r) => isInside(where, r)) && !(await inSessionWorktrees(where))) {
      // A path whose own folder exists is not a guess: the file just isn't
      // there yet (one the model is about to create, say). What is missing is
      // access to that folder, so ask for it, as for any folder not attached.
      if (found?.missing.length === 1 && (await stat(found.real).catch(() => null))?.isDirectory()) await needAccess(found.real);
      // Otherwise a missing path is usually a guess; the user may know where
      // the real one is.
      throw new AccessNeeded({ path: abs, kind: null });
    }
    throw new ToolError(`${given} does not exist`);
  }
  if (isSettingsFile(real)) throw new ToolError(`${given} holds this app's API keys and can't be read`);
  if (!roots.some((r) => isInside(real, r)) && !(await inSessionWorktrees(real))) await needAccess(real);
  return real;
}

const formatSize = (n: number) =>
  n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1)} KB` : `${(n / 1024 / 1024).toFixed(1)} MB`;

export const looksBinary = (buf: Buffer) => buf.subarray(0, 8000).includes(0);

const clip = (s: string) =>
  s.length > MAX_OUTPUT_CHARS ? `${s.slice(0, MAX_OUTPUT_CHARS)}\n… (output cut at ${MAX_OUTPUT_CHARS} characters)` : s;

// Directories first, then by name, so listings are stable.
const byTypeThenName = (a: Dirent, b: Dirent) =>
  Number(b.isDirectory()) - Number(a.isDirectory()) || a.name.localeCompare(b.name);

// "*.md" style globs; text without wildcards matches as a substring.
function namePattern(raw: string): RegExp {
  if (!/[*?]/.test(raw)) return new RegExp(raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
  const body = raw.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".");
  return new RegExp(`^${body}$`, "i");
}

interface WalkResult {
  files: AsyncGenerator<{ full: string; entry: Dirent }>;
  // Read after iterating: true if the walk stopped at MAX_WALK_FILES.
  capped: () => boolean;
}

// Breadth-first, so shallow files come first. Yields files and directories.
// A start that is a file (an attached file, or grep on one file) is yielded
// as-is instead of walked.
function walk(starts: string[]): WalkResult {
  let visited = 0;
  async function* files() {
    const queue: string[] = [];
    for (const start of starts) {
      if (!(await stat(start).catch(() => null))?.isFile()) queue.push(start);
      else if (!isSettingsFile(start) && ++visited <= MAX_WALK_FILES) {
        yield { full: start, entry: { name: path.basename(start), isFile: () => true, isDirectory: () => false } as Dirent };
      }
    }
    while (queue.length) {
      const dir = queue.shift()!;
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      for (const entry of entries.sort(byTypeThenName)) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          if (!SKIP_DIRS.has(entry.name)) queue.push(full);
        } else if (!entry.isFile() || isSettingsFile(full)) {
          continue;
        } else if (++visited > MAX_WALK_FILES) {
          return;
        }
        yield { full, entry };
      }
    }
  }
  return { files: files(), capped: () => visited > MAX_WALK_FILES };
}

// What an empty grep says about its reach: how many files it read, and which
// one if it was a single file, so a miss tells the model where it looked.
function searchedNote(count: number, firstFile: string): string {
  if (count === 0) return " No files were searched (nothing under that path matched, or the files were binary or too large).";
  return count === 1 ? ` 1 file was searched: ${firstFile}` : ` ${count} files were searched.`;
}

// `searched` is only used for an empty result; find_files passes none.
function summarize(results: string[], capped: boolean, none: string, searched = ""): string {
  if (results.length === 0) {
    return `${none}${capped ? ` in the first ${MAX_WALK_FILES} files; narrow the path.` : "."}${searched}`;
  }
  const note =
    results.length >= MAX_RESULTS
      ? `\n… stopped at ${MAX_RESULTS} results; narrow the pattern or path`
      : capped
        ? `\n… stopped after ${MAX_WALK_FILES} files; narrow the path`
        : "";
  return clip(`${results.join("\n")}${note}`);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

// A grep that found something: a first line with the totals (so the model sees
// how much there is even when the list is cut), then the listed lines, or with
// filesOnly one line per file. `listed` is capped at MAX_RESULTS; the totals
// cover every file the walk read.
function summarizeMatches(
  listed: string[],
  totals: { matches: number; files: number },
  capped: boolean,
  filesOnly: boolean,
): string {
  const shown = filesOnly ? totals.files : totals.matches;
  const cut = shown > MAX_RESULTS;
  const head = `${plural(totals.matches, "match", "matches")} in ${plural(totals.files, "file", "files")}${cut ? ` (showing the first ${MAX_RESULTS})` : ""}`;
  const note = cut
    ? `\n… stopped listing at ${MAX_RESULTS} ${filesOnly ? "files" : "results"}; narrow the pattern or path`
    : "";
  const walkNote = capped ? `\n… counted only the first ${MAX_WALK_FILES} files; narrow the path` : "";
  return clip(`${head}\n${listed.join("\n")}${note}${walkNote}`);
}

async function startsFor(scope: Scope, raw: unknown): Promise<string[]> {
  if (raw) return [await resolveAllowed(scope, raw)];
  const roots = reachableRoots(scope);
  if (roots.length === 0) throw new ToolError("Nothing is attached to this chat yet; pass an absolute path");
  return [...roots];
}

const listDirectory: ToolSpec = {
  name: "list_directory",
  group: "disk",
  effect: "none",
  label: "List folders",
  summary: "See which files and folders a folder contains, with sizes.",
  definition: fn(
    "list_directory",
    "List the files and folders in a directory. Call it with no path to see what's attached to this chat.",
    { type: "object", properties: { path: { type: "string", description: "Path of the directory, absolute or relative to the working directory." } } },
  ),
  async run(ctx, args) {
    const roots = reachableRoots(ctx);
    if (!args.path) {
      const lines = await Promise.all(
        roots.map(async (r) => ((await stat(r).catch(() => null))?.isDirectory() ? `${r}/` : r)),
      );
      return roots.length ? `Attached to this chat:\n${lines.join("\n")}` : "Nothing is attached to this chat.";
    }
    const dir = await resolveAllowed(ctx, args.path);
    if (!(await stat(dir)).isDirectory()) throw new ToolError(`${dir} is a file; use read_file`);
    const entries = (await readdir(dir, { withFileTypes: true })).sort(byTypeThenName);
    const lines = await Promise.all(
      entries.slice(0, MAX_LIST_ENTRIES).map(async (e) => {
        if (e.isDirectory()) return `${e.name}/`;
        if (e.isSymbolicLink()) return `${e.name} (link)`;
        const s = await stat(path.join(dir, e.name)).catch(() => null);
        return s ? `${e.name}  ${formatSize(s.size)}` : e.name;
      }),
    );
    const more = entries.length > MAX_LIST_ENTRIES ? `\n… and ${entries.length - MAX_LIST_ENTRIES} more` : "";
    return `${dir} (${entries.length} entries)\n${lines.join("\n")}${more}`;
  },
};

const readTextFile: ToolSpec = {
  name: "read_file",
  group: "disk",
  effect: "none",
  label: "Read files",
  summary: `Read text files, up to ${READ_LINE_LIMIT} lines at a time. Binary files and files over ${formatSize(MAX_READ_FILE_BYTES)} are refused.`,
  definition: fn(
    "read_file",
    `Read a text file. Returns up to ${READ_LINE_LIMIT} lines at a time; use start_line to read further. If you already know which part of the file you need, read only that part with start_line and max_lines instead of the whole file.`,
    {
      type: "object",
      properties: {
        path: { type: "string", description: "Path of the file, absolute or relative to the working directory." },
        start_line: { type: "integer", description: "First line to return, starting at 1." },
        max_lines: { type: "integer", description: `How many lines to return (default and most: ${READ_LINE_LIMIT}).` },
      },
      required: ["path"],
    },
  ),
  async run(ctx, args) {
    const { chatId } = ctx;
    const file = await resolveAllowed(ctx, args.path);
    const s = await stat(file);
    if (s.isDirectory()) throw new ToolError(`${file} is a directory; use list_directory`);
    if (s.size > MAX_READ_FILE_BYTES) throw new ToolError(`${file} is ${formatSize(s.size)}, too large to read`);
    const buf = await readFile(file);
    if (looksBinary(buf)) throw new ToolError(`${file} is a binary file (${formatSize(s.size)})`);

    const text = buf.toString("utf8");
    markRead(chatId, file, text);
    const lines = text.split("\n");
    const start = Math.max(1, Math.floor(Number(args.start_line) || 1));
    const count = Math.min(READ_LINE_LIMIT, Math.max(1, Math.floor(Number(args.max_lines) || READ_LINE_LIMIT)));
    const end = Math.min(lines.length, start + count - 1);
    if (start > lines.length) throw new ToolError(`${file} has only ${lines.length} lines`);
    const rest = end < lines.length ? `\n… (${lines.length - end} more lines; continue with start_line=${end + 1})` : "";
    const shown = lines.slice(start - 1, end);
    const reply = clip(`${file} (lines ${start}-${end} of ${lines.length})\n${shown.join("\n")}${rest}`);
    const outline = fileOutline(shown, start);
    return outline ? { text: reply, outline } : reply;
  },
};

const findFiles: ToolSpec = {
  name: "find_files",
  group: "disk",
  effect: "none",
  label: "Find files",
  summary: "Find files and folders by name, like *.md or lisbon*.",
  definition: fn(
    "find_files",
    "Find files and folders whose name matches a pattern. Use * and ? as wildcards (\"*.md\"); text without wildcards matches anywhere in the name. Case-insensitive. Skips .git and node_modules.",
    {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Name pattern, e.g. \"*.md\" or \"invoice\"." },
        path: { type: "string", description: "Directory to search in. Defaults to everything attached." },
      },
      required: ["pattern"],
    },
  ),
  async run(ctx, args) {
    const raw = String(args.pattern ?? "").trim();
    if (!raw) throw new ToolError("pattern is required");
    const re = namePattern(raw);
    const w = walk(await startsFor(ctx, args.path));
    const results: string[] = [];
    for await (const { full, entry } of w.files) {
      if (re.test(entry.name)) results.push(entry.isDirectory() ? `${full}/` : full);
      if (results.length >= MAX_RESULTS) break;
    }
    return summarize(results, w.capped(), `No names match "${raw}"`);
  },
};

// The lines of a file grep may read, or null when it skips the file (not a
// file, not matching include, too large, binary, unreadable).
async function searchableLines(full: string, entry: Dirent, include: RegExp | null): Promise<string[] | null> {
  if (!entry.isFile() || (include && !include.test(entry.name))) return null;
  const s = await stat(full).catch(() => null);
  if (!s || s.size > MAX_GREP_FILE_BYTES) return null;
  const buf = await readFile(full).catch(() => null);
  if (!buf || looksBinary(buf)) return null;
  return buf.toString("utf8").split("\n");
}

const matchLine = (full: string, index: number, line: string) => `${full}:${index + 1}: ${line.trim().slice(0, 200)}`;

const grep: ToolSpec = {
  name: "grep",
  group: "disk",
  effect: "none",
  label: "Grep",
  summary: "Search inside files with a regular expression, optionally only in files like *.ts.",
  definition: fn(
    "grep",
    "Search file contents for a regular expression (JavaScript syntax) and return matching lines as path:line: text, " +
      "after a first line that says how many matches there were in how many files (the list stops at " +
      `${MAX_RESULTS} lines, the count does not). Skips binary files, files over 1 MB, .git and node_modules.`,
    {
      type: "object",
      properties: {
        pattern: { type: "string", description: "Regular expression, e.g. \"TODO|FIXME\" or \"function \\\\w+Chat\"." },
        path: { type: "string", description: "File or directory to search. Defaults to everything attached." },
        include: { type: "string", description: "Only search files whose name matches this, e.g. \"*.ts\"." },
        ignore_case: { type: "boolean", description: "Match regardless of case. Default false." },
        files_only: {
          type: "boolean",
          description: "List each file that has a match once, with how many matches it has, instead of the matching lines. Use it to see which files hold something before reading lines. Default false.",
        },
      },
      required: ["pattern"],
    },
  ),
  audit: (args) => ({ path: textFact(args.path, 200), include: textFact(args.include, 100), filesOnly: args.files_only === true }),
  async run(ctx, args) {
    const raw = String(args.pattern ?? "");
    if (!raw) throw new ToolError("pattern is required");
    let re: RegExp;
    try {
      re = new RegExp(raw, args.ignore_case ? "i" : "");
    } catch (e: any) {
      throw new ToolError(e.message);
    }
    const include = args.include ? namePattern(String(args.include)) : null;

    const starts = await startsFor(ctx, args.path);
    const w = walk(starts);
    const filesOnly = args.files_only === true;
    // What is listed stops at MAX_RESULTS; the counts go on through every file
    // the walk reads (its own file cap bounds the work).
    const results: string[] = [];
    const totals = { matches: 0, files: 0 };
    const perFile: { file: string; count: number }[] = [];
    let searched = 0;
    let firstSearched = "";
    for await (const { full, entry } of w.files) {
      const lines = await searchableLines(full, entry, include);
      if (!lines) continue;
      if (++searched === 1) firstSearched = full;
      let count = 0;
      for (let i = 0; i < lines.length; i++) {
        const line = lines[i].slice(0, MAX_GREP_LINE_CHARS);
        if (!re.test(line)) continue;
        count++;
        if (!filesOnly && results.length < MAX_RESULTS) results.push(matchLine(full, i, line));
      }
      if (!count) continue;
      totals.matches += count;
      totals.files++;
      if (perFile.length < MAX_OUTLINE_FILES) perFile.push({ file: full, count });
      if (filesOnly && results.length < MAX_RESULTS) results.push(`${full} (${plural(count, "match", "matches")})`);
    }
    if (totals.matches > 0) {
      const reply = summarizeMatches(results, totals, w.capped(), filesOnly);
      const outline = matchOutline(totals, perFile);
      return outline ? { text: reply, outline } : reply;
    }
    return summarize(results, w.capped(), `No lines match /${raw}/`, searchedNote(searched, firstSearched));
  },
};

const locatePath: ToolSpec = {
  name: "locate_path",
  group: "disk",
  effect: "none",
  label: "Ask where things are",
  summary: "Ask you to pick a file or folder the model only knows by name, like \"the wicho project\".",
  definition: fn(
    "locate_path",
    "Ask the user to pick a file or folder they mentioned without its full path, like \"my notes\" or \"the " +
      "wicho project\". They choose it in a file dialog, it's attached to the chat (or, for a folder in a chat with no working " +
      "directory, they may make it the working directory), and you get its path. " +
      "Use this instead of guessing paths.",
    {
      type: "object",
      properties: {
        description: { type: "string", description: "What to find, in the user's words, e.g. \"the wicho project\"." },
        kind: { type: "string", enum: ["file", "folder"], description: "Whether it's a file or a folder." },
      },
      required: ["description", "kind"],
    },
  ),
  async run(_ctx, args) {
    const description = String(args.description ?? "").trim();
    if (!description) throw new ToolError("description is required");
    throw new LocateNeeded({ description, kind: args.kind === "file" ? "file" : "folder" });
  },
};

export const DISK_TOOLS = [listDirectory, readTextFile, findFiles, grep, locatePath];

// Resolves a path the user wants to attach: ~ expanded, symlinks followed.
// Throws a message meant for the user if it can't be attached.
async function resolveAttachment(raw: unknown): Promise<AttachmentTarget> {
  const given = expandHome(String(raw ?? "").trim());
  if (!path.isAbsolute(given)) throw new Error("Enter a full path, like ~/Projects or /Users/you/notes.txt");
  let real: string;
  try {
    real = await realpath(given);
  } catch {
    throw new Error(`${given} does not exist`);
  }
  if (isSettingsFile(real)) throw new Error("That file holds this app's API keys and can't be attached");
  const s = await stat(real);
  if (!s.isFile() && !s.isDirectory()) throw new Error(`${real} is not a file or folder`);
  return { path: real, kind: s.isDirectory() ? "folder" : "file" };
}

// Re-checks the attachments a chat sends with each request, since the
// browser could send anything: keeps the ones that still resolve.
export async function checkAttachments(raw: unknown): Promise<string[]> {
  const given = Array.isArray(raw) ? raw.filter((p): p is string => typeof p === "string") : [];
  const resolved = await Promise.all(given.map((p) => resolveAttachment(p).catch(() => null)));
  return [...new Set(resolved.filter((r) => r !== null).map((r) => r.path))];
}

// The same for a chat's working directory: it must still exist and be a
// folder, else the chat has none (null).
export async function checkWorkingDir(raw: unknown): Promise<string | null> {
  const [dir] = typeof raw === "string" ? await checkAttachments([raw]) : [];
  return dir && (await stat(dir).catch(() => null))?.isDirectory() ? dir : null;
}

// Opens the macOS file or folder dialog and returns the POSIX paths picked,
// or none if the user cancels. The browser can't do this: its file picker
// hides where a file lives, and the disk tools need the real path.
function pickPaths(kind: "file" | "folder"): Promise<string[]> {
  const script = [
    // Brings the dialog to the front; otherwise it can open behind the browser.
    "activate",
    `set picked to choose ${kind} with prompt "Attach to this chat" with multiple selections allowed`,
    'set out to ""',
    'repeat with p in picked\nset out to out & POSIX path of p & linefeed\nend repeat',
    "out",
  ].join("\n");
  return execFile("osascript", ["-e", script], undefined, { why: "file.pick" }).then(
    ({ stdout }) => stdout.split("\n").filter(Boolean),
    (err: Error & { stderr?: string }) => {
      const stderr = err.stderr ?? "";
      // -128 is "User canceled".
      if (stderr.includes("-128")) return [];
      throw new Error(stderr.trim() || err.message);
    },
  );
}

// Handles /api/attachments/{check,pick}; returns false for anything else.
export async function attachmentRoutes({ req, res, parts, method }: Route): Promise<boolean> {
  if (parts[0] !== "attachments" || method !== "POST") return false;
  if (parts[1] === "check") {
    const { path: raw } = await readJson(req);
    try {
      sendJson(res, 200, await resolveAttachment(raw));
    } catch (e: any) {
      throw new HttpError(400, e.message);
    }
    return true;
  }
  if (parts[1] === "pick") {
    if (process.platform !== "darwin") throw new HttpError(501, "The file dialog is only available on macOS");
    const { kind } = await readJson(req);
    const picked = await pickPaths(kind === "folder" ? "folder" : "file");
    const targets = await Promise.all(picked.map((p) => resolveAttachment(p).catch(() => null)));
    sendJson(res, 200, { attachments: targets.filter((t) => t !== null) });
    return true;
  }
  return false;
}
