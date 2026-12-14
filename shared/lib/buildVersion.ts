// The build's version string: `<YYYYMMDD>-<8-char-git-hash>`, e.g.
// `20261214-a1b2c3d4`. The date is the day the build runs (the builder's own
// clock, local time); the hash is the repo's HEAD, short to 8 characters. The
// pair says, from the label alone, how old a build is — nothing else.
//
// This module is pure: it never runs git itself. The git call arrives
// injected (readHeadHash), so unit tests pass a fake and no test starts a
// program (project rule), and the wiring decides how git is reached — the
// server goes through runGit (backend/io/git.ts), the build config through
// whatever it already uses. Git's own arguments for the hash live here as a
// constant so every wiring asks the same question the same way.
//
// No git, no repo, no hash: the answer is null — an unknown version is
// unknown, never invented. Callers fall back; the version is a label and
// never decides staleness (the bundle file-name set decides that, see
// backend/sessions/buildFreshness.ts).

// The git arguments that read HEAD's short hash. Any wiring runs exactly
// this: `git rev-parse --short=8 HEAD` in the repo folder.
export const HEAD_HASH_ARGS = ["rev-parse", "--short=8", "HEAD"] as const;

// How the hash is read: resolves with what git printed (the wiring trims and
// checks it), or null when git failed or the folder is not a repository.
export type HeadHashReader = (repoDir: string) => Promise<string | null>;

export interface BuildVersionInput {
  // The repo folder the build runs from; handed to the reader unchanged.
  repoDir: string;
  // How the short hash of HEAD is read. Answers null for "no version".
  readHeadHash: HeadHashReader;
  // The build's clock, for the date half; defaults to now at the call.
  now?: Date;
}

// The date half: the day in compact form, `YYYYMMDD`, in the builder's own
// time zone (the version says when the build ran, for the person running it).
export function compactDate(day: Date): string {
  const y = day.getFullYear().toString().padStart(4, "0");
  const m = (day.getMonth() + 1).toString().padStart(2, "0");
  const d = day.getDate().toString().padStart(2, "0");
  return `${y}${m}${d}`;
}

// The whole version, or null when there is no version to say: git failed,
// the folder is not a repository, or git printed nothing usable. An unusable
// hash (empty or not the 8 hex characters `rev-parse --short=8` gives) is
// treated the same as no hash — a half-right label is worse than none.
export async function buildVersion({ repoDir, readHeadHash, now = new Date() }: BuildVersionInput): Promise<string | null> {
  let raw: string | null;
  try {
    raw = await readHeadHash(repoDir);
  } catch {
    return null;
  }
  const hash = (raw ?? "").trim().toLowerCase();
  if (!/^[0-9a-f]{8}$/.test(hash)) return null;
  return `${compactDate(now)}-${hash}`;
}

// Whether a string has the shape a build version has: `YYYYMMDD-<8 hex>`.
// For showing or comparing labels, never for deciding staleness.
export function isBuildVersion(value: string): boolean {
  return /^\d{8}-[0-9a-f]{8}$/.test(value);
}