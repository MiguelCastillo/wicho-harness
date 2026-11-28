import { useEffect, useState } from "react";
import { type Kind, getConnectors } from "../../shared/api";

// The kinds of connector the user has (null until the list arrives, or when
// it can't be read: unknown, which shows nothing kind-specific).
export function useConnectorKinds(): Kind[] | null {
  const [kinds, setKinds] = useState<Kind[] | null>(null);
  useEffect(() => {
    let live = true;
    getConnectors()
      .then((l) => live && setKinds(l.connectors.map((c) => c.kind)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, []);
  return kinds;
}
