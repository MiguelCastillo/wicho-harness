import type { WorkEntry } from "../../shared/api";

// What state the work is in, in plain words. Moved here from WorkPanel.tsx so
// the filter and the panel read one definition.
export function workState(e: WorkEntry): string {
  if (e.kind === "loose") return "Has uncommitted files";
  if (e.uncommitted > 0) return "Has uncommitted files";
  if (e.merged) return "Merged";
  if (e.kind === "worktree") return "Finished and committed";
  return "Needs a decision";
}

// The work panel's filter: which buckets it shows, as a set of checked
// buckets — several at once. A bucket is the workState wording of its
// entries, so buckets come from the entries themselves: a new kind of work
// card gets its own bucket without the filter knowing it. All checked shows
// everything; none checked shows nothing.
export type WorkBucket = string;

// The bucket an entry sits in. Every entry sits in exactly one: its own
// state's wording.
export const bucketOf = (e: WorkEntry): WorkBucket => workState(e);

// A bucket's dot colour, a theme palette key (see JobsFilterMenu.tsx).
export type WorkDotColor = "warning" | "success" | "info" | "error" | "grey";

// The colour a state without a registry entry gets: neutral, like a default
// chip, so an unknown state never disappears.
export const DEFAULT_DOT_COLOR: WorkDotColor = "grey";

// The registry: the states this build knows, in the order the filter lists
// them, with the label and dot colour the filter draws. The colours match
// the chips in WorkPanel.tsx: warning for "needs a look", success for done,
// grey (the default chip) for merged. A state missing here still gets a
// bucket — its own wording as the label, DEFAULT_DOT_COLOR as the colour.
export const KNOWN_STATES: { state: string; label: string; color: WorkDotColor }[] = [
  { state: "Needs a decision", label: "Needs a decision", color: "warning" },
  { state: "Has uncommitted files", label: "Has uncommitted files", color: "warning" },
  { state: "Finished and committed", label: "Finished and committed", color: "success" },
  { state: "Merged", label: "Merged", color: "grey" },
];

// The ordered buckets the entries actually sit in: known states in registry
// order first, then any unknown states in first-seen order. A bucket appears
// only when at least one entry sits in it.
export function workBuckets(entries: WorkEntry[]): WorkBucket[] {
  const known = new Set(KNOWN_STATES.map((k) => k.state));
  const seen: WorkBucket[] = [];
  for (const e of entries) {
    const b = bucketOf(e);
    if (!seen.includes(b)) seen.push(b);
  }
  const ordered = KNOWN_STATES.map((k) => k.state).filter((s) => seen.includes(s));
  return [...ordered, ...seen.filter((s) => !known.has(s))];
}

// The look of a bucket: the registry's label and colour, or — for a state a
// newer server added — the state's own wording and the default colour.
export function bucketLook(bucket: WorkBucket): { label: string; color: WorkDotColor } {
  const known = KNOWN_STATES.find((k) => k.state === bucket);
  return known ? { label: known.label, color: known.color } : { label: bucket, color: DEFAULT_DOT_COLOR };
}

// The buckets checked by default: every bucket the entries show. Defaulting
// to all means a newly added type of work card appears checked without the
// filter being touched.
export const defaultBuckets = (entries: WorkEntry[]): WorkBucket[] => workBuckets(entries);

// Whether an entry shows under a set of checked buckets: its bucket is one
// of them.
export const matchesBuckets = (e: WorkEntry, checked: WorkBucket[]) => checked.includes(bucketOf(e));

// How many entries sit under each bucket, whatever is checked. Buckets with
// no entry are absent, as they have no bucket in the list.
export function bucketCounts(entries: WorkEntry[]): Record<WorkBucket, number> {
  const counts: Record<WorkBucket, number> = {};
  for (const e of entries) {
    const b = bucketOf(e);
    counts[b] = (counts[b] ?? 0) + 1;
  }
  return counts;
}