// Which id a "New session" press opens, apart from the component so it can be
// tested.
import type { SessionSummary } from "../../shared/types/index";

// The remembered id is reused only while it is still an unsent new chat. The
// server may hold it as a draft (typed text, nothing sent yet): that row's
// `draft` field is non-empty until a message goes, so such a row is still
// reusable. A row without it has messages: sent, so the press starts a fresh
// one. Either way the id handed back is the one the press remembers, so the
// press after that can bring this box back.
export function reuseOrNew(lastNewId: string, row: SessionSummary | undefined, freshId: string): string {
  const reuse = !!lastNewId && (!row || !!row.draft);
  return reuse ? lastNewId : freshId;
}