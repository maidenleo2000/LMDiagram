// Combina los cambios de dos equipos sobre el mismo diagrama, elemento por
// elemento. `base` es lo último que ambos tenían en común; cada elemento lleva
// `version`/`versionNonce`, que cambian en cada modificación.

import type { El } from "./types";
import { repairReferences } from "./scene";

const changed = (a: El | undefined, b: El | undefined): boolean =>
  !a !== !b || (!!a && !!b && (a.version !== b.version || a.versionNonce !== b.versionNonce));

/**
 * Para cada elemento: si cambió de un solo lado, gana ese lado (también si se
 * borró); si cambió de los dos, gana el de versión más alta (empate: el local),
 * y una edición le gana a un borrado. Se respeta el orden local y los
 * elementos nuevos del otro equipo se agregan al final.
 */
export function mergeElements(base: El[], local: El[], remote: El[]): El[] {
  const b = new Map(base.map((e) => [e.id, e]));
  const l = new Map(local.map((e) => [e.id, e]));
  const r = new Map(remote.map((e) => [e.id, e]));
  const pick = (id: string): El | undefined => {
    const le = l.get(id),
      re = r.get(id),
      be = b.get(id);
    const lc = changed(be, le),
      rc = changed(be, re);
    if (lc && !rc) return le;
    if (rc && !lc) return re;
    if (!lc && !rc) return le;
    if (!le) return re; // borrado aquí, editado allá: se conserva la edición
    if (!re) return le;
    return re.version > le.version ? re : le;
  };
  const out: El[] = [];
  const seen = new Set<string>();
  for (const e of [...local, ...remote]) {
    if (seen.has(e.id)) continue;
    seen.add(e.id);
    const chosen = pick(e.id);
    if (chosen) out.push(structuredClone(chosen));
  }
  repairReferences(out);
  return out;
}
