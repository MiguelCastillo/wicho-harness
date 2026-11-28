import { useEffect, useState } from "react";
import { getConnectors, listModels } from "../../shared/api";
import { connection } from "../../shared/connections";
import type { PreferenceRow } from "../../shared/connections";

// The levels a choice row offers: those the profiles of the models on the
// user's connectors list, each once, in the order first seen. Only loaded
// models have a profile, so a model that is not loaded adds none. Empty until
// the answer arrives, and when nothing can be read: unknown offers nothing.
export function useRowLevels(row: PreferenceRow | undefined): string[] {
  const [levels, setLevels] = useState<string[]>([]);
  useEffect(() => {
    const levelsOf = row?.levels;
    if (!levelsOf) return;
    let live = true;
    (async () => {
      const found = new Set<string>();
      const { connectors } = await getConnectors();
      for (const c of connectors) {
        if (!connection(c.kind).preferenceRows?.some((r) => r.key === row.key)) continue;
        const models = await listModels(c.id).catch(() => []);
        for (const m of models) for (const l of levelsOf(m.capabilities)) found.add(l);
      }
      if (live) setLevels([...found]);
    })().catch(() => {});
    return () => {
      live = false;
    };
  }, [row?.key]);
  return levels;
}
