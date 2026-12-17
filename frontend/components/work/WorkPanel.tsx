import { Box, Button, Chip, Typography } from "@mui/material";
import type { WorkEntry } from "../../../shared/api";
import { PANEL_VARIANTS } from "../shared/Panel";
import { sessionHash } from "../../../shared/state/sessionRoute";
import { ago } from "./SessionsPanel";
import { matchesBuckets, workState, type WorkBucket } from "../../state/workList";

// The state wording lives in the filter's state module (workList.ts) so the
// panel and the filter read one definition; re-exported for existing importers.
export { workState };

// How many file names an entry lists before "and N more".
const FILES_SHOWN = 5;

// Leftover files are never "merged": they still have to be cleaned up.
const isMerged = (e: WorkEntry) => e.merged && e.uncommitted === 0;

// The chip's look for each state, chosen from the state's wording. One
// convention across the panel's entries: a solid fill only when the state
// wants attention now, an outline for everything else (the jobs panel follows
// the same rule).
function stateChip(state: string): { color: "warning" | "success" | "default"; variant: "filled" | "outlined" } {
  switch (state) {
    case "Needs a decision":
      return { color: "warning", variant: "filled" };
    case "Has uncommitted files":
      return { color: "warning", variant: "outlined" };
    case "Finished and committed":
      return { color: "success", variant: "outlined" };
    default:
      return { color: "default", variant: "outlined" };
  }
}

// How soon an entry needs a look: lower comes first, merged entries last.
function attentionRank(e: WorkEntry): number {
  switch (workState(e)) {
    case "Needs a decision":
      return 0;
    case "Has uncommitted files":
      return 1;
    case "Finished and committed":
      return 2;
    default:
      return 3;
  }
}

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? "" : "s"}`;

// How big the set of changes is: "3 files" (or "No files changed").
export function workSize(e: WorkEntry): string {
  return e.filesTotal === 0 ? "No files changed" : plural(e.filesTotal, "file");
}

// The groups, in the order shown. Each takes the entries of one kind.
const GROUPS: { kind: WorkEntry["kind"]; title: string }[] = [
  { kind: "worktree", title: "Thread branches" },
  { kind: "branch", title: "Older branches" },
  { kind: "loose", title: "Loose files" },
];

function Entry({ entry: e, onFollowUp }: { entry: WorkEntry; onFollowUp?: (entry: WorkEntry) => void }) {
  const shown = e.files.slice(0, FILES_SHOWN);
  const more = e.filesTotal - shown.length;
  return (
    // A flowing entry (Panel.tsx's flowEntry): no fill, no left bar, a hairline
    // under each entry but the last, so rows read as one list, not as boxes.
    // Merged entries dim, like before.
    <Box sx={{ ...PANEL_VARIANTS.flowEntry, opacity: isMerged(e) ? 0.6 : 1 }}>
      <Box sx={{ width: "100%", minWidth: 0 }} data-work-entry={e.kind}>
        <Typography
          variant="body2"
          sx={{
            fontWeight: 500,
            overflowWrap: "anywhere",
            display: "-webkit-box",
            WebkitLineClamp: 3,
            WebkitBoxOrient: "vertical",
            overflow: "hidden",
          }}
        >
          {e.purpose ?? "No description"}
        </Typography>
        <Typography variant="caption" color="text.secondary" component="div" sx={{ overflowWrap: "anywhere" }}>
          {e.kind === "loose" ? "In the main folder" : (e.branch ?? e.name)}
        </Typography>
        {/* Every block after the title pair carries the same 12px top margin,
            so the gaps inside a card match its own padding and read evenly. */}
        <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", alignItems: "center", columnGap: 1 }}>
          <Chip size="small" label={workState(e)} {...stateChip(workState(e))} />
          <Typography variant="caption" color="text.secondary" sx={{ overflowWrap: "anywhere" }}>
            {[
              e.unmerged ? plural(e.unmerged, "commit") : "",
              e.uncommitted > 0 && e.kind !== "loose" ? `${e.uncommitted} uncommitted` : "",
              isMerged(e) && e.filesTotal === 0 ? "" : workSize(e),
              // The server sends git's commit time in seconds; ago wants milliseconds.
              e.lastCommitTime ? ago(e.lastCommitTime * 1000) : "",
            ]
              .filter(Boolean)
              .join(" · ")}
          </Typography>
        </Box>
        {shown.length > 0 && (
          <Typography variant="caption" color="text.secondary" component="div" sx={{ mt: 1.5, overflowWrap: "anywhere" }}>
            {shown.join(", ")}
            {more > 0 ? ` and ${more} more` : ""}
          </Typography>
        )}
        {(e.source || (onFollowUp && !isMerged(e))) && (
          <Box sx={{ mt: 1.5, display: "flex", flexWrap: "wrap", alignItems: "center", gap: 1 }}>
            {e.source && (
              <Button size="small" variant="outlined" component="a" href={sessionHash(e.source)}>
                Open chat
              </Button>
            )}
            {onFollowUp && !isMerged(e) && (
              <Button size="small" variant="outlined" onClick={() => onFollowUp(e)}>
                Follow up
              </Button>
            )}
          </Box>
        )}
      </Box>
    </Box>
  );
}

// Work started but not yet in the main branch of this project: what each set
// of changes is for, what state it is in, and how big it is. Follow up asks the chat about it.
// Rendered inside the sessions panel, under a collapsible section header; the
// filter dropdown sits above the list there, so the checked buckets come in
// from the sessions panel. Without `checked` every entry shows.
export default function WorkPanel({
  entries,
  onFollowUp,
  checked,
}: {
  entries: WorkEntry[];
  onFollowUp?: (entry: WorkEntry) => void;
  // Which buckets to show (see workList.ts). None checked shows none; all
  // checked shows every entry. The grouping by kind stays: the filter only
  // removes rows.
  checked?: WorkBucket[];
}) {
  const visible = checked ? entries.filter((e) => matchesBuckets(e, checked)) : entries;
  return (
    <Box sx={{ width: "100%" }}>
      {entries.length === 0 ? (
        <Typography variant="body2" color="text.secondary" sx={{ px: 1 }}>
          Nothing is in progress.
        </Typography>
      ) : visible.length === 0 ? (
        // There is work, the filter just hides all of it.
        <Typography variant="body2" color="text.secondary" sx={{ px: 1 }}>
          Nothing matches the filter.
        </Typography>
      ) : (
        <Box sx={{ overflowY: "auto", flexGrow: 1, pb: 1, display: "flex", flexDirection: "column", gap: 2 }}>
          {GROUPS.map((g) => {
            // Array.sort is stable, so equal ranks keep the server's order.
            const items = visible.filter((e) => e.kind === g.kind).sort((a, b) => attentionRank(a) - attentionRank(b));
            if (items.length === 0) return null;
            return (
              <Box key={g.kind} component="section" aria-label={g.title} sx={{ display: "flex", flexDirection: "column", gap: 1 }}>
                <Typography variant="caption" color="text.secondary" sx={{ fontWeight: 500, px: 1 }}>
                  {g.title} ({items.length})
                </Typography>
                {items.map((e) => (
                  <Entry key={`${e.kind}:${e.folder}:${e.branch ?? e.name}`} entry={e} onFollowUp={onFollowUp} />
                ))}
              </Box>
            );
          })}
        </Box>
      )}
    </Box>
  );
}
