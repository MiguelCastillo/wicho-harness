// The chat's permissions rules: the project's own rules file, and nothing else.
//
// A project can carry a permissions file in its own permissions folder
// (PERMISSIONS_DIR_NAME/PERMISSIONS_FILE_NAME from the shared module) inside
// the working directory, the same shape as a project's skills folder,
// versioned with the code. This reads it and parses it with the shared format
// (shared/lib/permissions.ts). There are no shipped defaults: a missing file
// means no rules at all, so every command and path asks; a broken one counts
// as no rules too, and `problem` says in plain words what could not be used.
// Nothing here throws: the decisions taken with the result only ever fall to
// ask, which is what a broken file should do.
//
// The working folder is the chat's own and absolute, never the server's; an
// unset or relative one has no project file (like the skills folder).

import { readFile } from "node:fs/promises";
import path from "node:path";
import {
  decideFilePath,
  decideShellCommand,
  parsePermissionsFile,
  PERMISSIONS_DIR_NAME,
  PERMISSIONS_FILE_NAME,
  PERMISSIONS_VERSION,
  type PermissionDecision,
  type PermissionsRules,
} from "../../shared/lib/permissions.ts";
import type { Approval } from "../tools/toolkit.ts";

export type ProjectPermissions = {
  /** The project's own rules, and nothing but them. */
  rules: PermissionsRules;
  /** Plain words about parts of the project file that could not be used, or
   *  absent when the file is fine or missing. */
  problem?: string;
};

// No rules at all: every command and path this is used on asks (unknown is
// never "none").
function noRules(): PermissionsRules {
  return { version: PERMISSIONS_VERSION, shell: [], files: [] };
}

// A file rule's glob is matched against whole absolute paths, so a file that
// travels with the code cannot name its own project's folder without an
// absolute path of one machine. A leading `{cwd}` is the way: it stands for
// the chat's working directory, rewritten here where it is known, so a file
// rule can say `{cwd}/**` and mean "this project's folder, wherever it is".
function withCwd(rules: PermissionsRules, workingDir: string): PermissionsRules {
  const root = workingDir.length > 1 && workingDir.endsWith("/") ? workingDir.slice(0, -1) : workingDir;
  return {
    version: rules.version,
    shell: rules.shell,
    files: rules.files.map((rule) =>
      rule.pattern === "{cwd}" || rule.pattern.startsWith("{cwd}/")
        ? { ...rule, pattern: root + rule.pattern.slice("{cwd}".length) }
        : rule,
    ),
  };
}

export async function loadProjectPermissions(workingDir?: string | null): Promise<ProjectPermissions> {
  if (typeof workingDir !== "string" || !path.isAbsolute(workingDir)) {
    return { rules: noRules() };
  }
  const file = path.join(workingDir, PERMISSIONS_DIR_NAME, PERMISSIONS_FILE_NAME);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch {
    // Missing or unreadable: no rules, without a word about it.
    return { rules: noRules() };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      rules: noRules(),
      problem: "The project's permissions file is not valid JSON, so nothing in it is used.",
    };
  }
  const parsed = parsePermissionsFile(raw);
  return {
    rules: withCwd(parsed.rules, workingDir),
    ...(parsed.problem ? { problem: parsed.problem } : {}),
  };
}

/** The rules decision for one approval, or null when no rule space covers it.
 *  Both shell doors — run_command and start_job — raise a "command" approval
 *  and go through the shell space (the one matcher, splitCommand inside it);
 *  file changes go through the files space. Removing a worktree has no space
 *  yet, so it gets null: it always asks (unknown is never "none"). A decision
 *  carries the matched rule's reason and label (when it has one); askUser puts
 *  those into the question when the effect is ask, so the prompt's note is the
 *  rule's own words. The working directory is the chat's own, as always. */
export async function decideApproval(
  workingDir: string | null | undefined,
  approval: Approval,
): Promise<PermissionDecision | null> {
  const { rules } = await loadProjectPermissions(workingDir);
  if (approval.type === "command") return decideShellCommand(rules, approval.command);
  if (approval.type === "change") return decideFilePath(rules, approval.path);
  return null;
}