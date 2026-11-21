import { describe, expect, it } from "vitest";
import { mergeElements } from "../src/merge";
import { DEFAULT_STYLE, newElement } from "../src/scene";
import type { El } from "../src/types";

const rect = (id: string, x: number, version = 1): El =>
  Object.assign(newElement("rectangle", x, 0, DEFAULT_STYLE), { id, width: 100, height: 50, version, versionNonce: version });
const edit = (el: El, patch: Partial<El>): El => ({ ...structuredClone(el), ...patch, version: el.version + 1, versionNonce: el.versionNonce + 1000 });

describe("combinar cambios de dos equipos", () => {
  const a = rect("a", 0),
    b = rect("b", 200),
    c = rect("c", 400);
  const base = [a, b, c];

  it("conserva lo que cambió cada uno en elementos distintos", () => {
    const local = [edit(a, { x: 10 }), b, c];
    const remote = [a, edit(b, { x: 210 }), c];
    const out = mergeElements(base, local, remote);
    expect(out.map((e) => [e.id, e.x])).toEqual([["a", 10], ["b", 210], ["c", 400]]);
  });

  it("suma los elementos nuevos de los dos lados", () => {
    const local = [...base, rect("nuevoLocal", 600)];
    const remote = [...base, rect("nuevoRemoto", 800)];
    expect(mergeElements(base, local, remote).map((e) => e.id)).toEqual(["a", "b", "c", "nuevoLocal", "nuevoRemoto"]);
  });

  it("respeta los borrados hechos en un solo lado", () => {
    const local = [a, c]; // aquí se borró b
    const remote = [a, b, edit(c, { x: 450 })];
    const out = mergeElements(base, local, remote);
    expect(out.map((e) => e.id)).toEqual(["a", "c"]);
    expect(out.find((e) => e.id === "c")!.x).toBe(450);
  });

  it("si los dos cambian el mismo elemento gana la versión más alta; una edición le gana a un borrado", () => {
    const local = [edit(a, { x: 1 }), b, c];
    const remote = [edit(edit(a, { x: 2 }), { x: 3 }), b];
    const out = mergeElements(base, local, remote);
    expect(out.find((e) => e.id === "a")!.x).toBe(3);
    // c: borrado allá sin cambios aquí → se borra
    expect(out.some((e) => e.id === "c")).toBe(false);
    const local2 = [a, b, edit(c, { x: 999 })];
    const remote2 = [a, b]; // c borrado allá, editado aquí
    expect(mergeElements(base, local2, remote2).find((e) => e.id === "c")!.x).toBe(999);
  });

  it("sin base común (por ejemplo tras reabrir sin conexión) no pierde elementos", () => {
    const local = [edit(a, { x: 5 }), b];
    const remote = [a, edit(b, { x: 205 }), c];
    const out = mergeElements([], local, remote);
    expect(out.map((e) => [e.id, e.x])).toEqual([["a", 5], ["b", 205], ["c", 400]]);
  });
});
