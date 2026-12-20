// The chat's permissions rules: the project's own rules file, on top of the
// app's default effect.
//
// A project can carry a permissions file in its own permissions folder
// (PERMISSIONS_DIR_NAME/PERMISSIONS_FILE_NAME from the shared module) inside
// the working directory, the same shape as a project's skills folder,
// versioned with the code. This reads it and parses it with the shared format
// (shared/lib/permissions.ts). There are no shipped rules: a missing file
// means no rules at all.
//
// The app's saved default effect (Store.defaultPermissionsEffect, "ask" until
// the user chooses otherwise) is what a command or path no rule covers falls
// to — but only for a project whose file is there and parsed cleanly. A
// missing, unreadable or invalid file forces ask whatever the setting is
// (`forcedAsk`), so no absent or broken file can silently allow: a dropped
// rule may have been a deny, and with the default set to allow its commands
// would run. `problem` says in plain words what could not be used. Nothing
// here throws: the decisions taken with the result only ever fall to ask or
// to the setting.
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
  type RuleEffect,
} from "../../shared/lib/permissions.ts";
import type { Approval } from "../tools/toolkit.ts";
import { load } from "./store.ts";

export type ProjectPermissions = {
  /** The project's own rules, and nothing but them. */
  rules: PermissionsRules;
  /** Plain words about parts of the project file that could not be used, or
   *  absent when the file is fine or missing. */
  problem?: string;
  /** True when the project file is not there, or is there but can't be used
   *  whole (unreadable, not valid JSON, a version this app doesn't understand,
   *  or rules that had to be dropped). Decisions then fall to ask whatever
   *  the app's default effect is, so an absent or broken file can never
   *  silently allow. */
  forcedAsk: boolean;
};

// No rules at all.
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
    // No project, no file: the setting never applies here (unknown is never "none").
    return { rules: noRules(), forcedAsk: true };
  }
  const file = path.join(workingDir, PERMISSIONS_DIR_NAME, PERMISSIONS_FILE_NAME);
  let text: string;
  try {
    text = await readFile(file, "utf8");
  } catch (e: any) {
    if (e?.code === "ENOENT") {
      // Missing: no rules, without a word about it. A project with no file
      // has no rules to layer on the setting, so it asks.
      return { rules: noRules(), forcedAsk: true };
    }
    // There but unreadable: as invalid.
    return {
      rules: noRules(),
      problem: "The project's permissions file could not be read, so nothing in it is used.",
      forcedAsk: true,
    };
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return {
      rules: noRules(),
      problem: "The project's permissions file is not valid JSON, so nothing in it is used.",
      forcedAsk: true,
    };
  }
  const parsed = parsePermissionsFile(raw);
  return {
    rules: withCwd(parsed.rules, workingDir),
    ...(parsed.problem ? { problem: parsed.problem } : {}),
    forcedAsk: parsed.problem !== undefined,
  };
}

/** The rules decision for one approval, or null when no rule space covers it.
 *  Both shell doors — run_command and start_job — raise a "command" approval
 *  and go through the shell space (the one matcher, splitCommand inside it);
 *  file changes go through the files space. Removing a worktree has no space
 *  yet, so it gets null: it always asks (unknown is never "none"), and the
 *  path questions behave the same. A decision carries the matched rule's
 *  reason and label (when it has one); askUser puts those into the question
 *  when the effect is ask, so the prompt's note is the rule's own words. When
 *  no rule covers, the decision is the app's default effect — ask, unless the
 *  user set it otherwise and the project's file is there and parsed cleanly.
 *  The working directory is the chat's own, as always. */
export async function decideApproval(
  workingDir: string | null | undefined,
  approval: Approval,
): Promise<PermissionDecision | null> {
  const { rules, forcedAsk } = await loadProjectPermissions(workingDir);
  const fallback: RuleEffect = forcedAsk ? "ask" : (await load()).defaultPermissionsEffect;
  if (approval.type === "command") return decideShellCommand(rules, approval.command, fallback);
  if (approval.type === "change") return decideFilePath(rules, approval.path, fallback);
  return null;
}