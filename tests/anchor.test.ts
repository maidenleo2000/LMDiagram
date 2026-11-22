import { describe, expect, it } from "vitest";
import { DEFAULT_STYLE, Scene, anchorFor, newElement, setAbsolutePoints } from "../src/scene";

const mk = (id: string, x: number, y: number, w = 200, h = 100) =>
  Object.assign(newElement("rectangle", x, y, DEFAULT_STYLE), { id, width: w, height: h });

describe("anclar flechas en el punto elegido", () => {
  it("soltar en el centro no ancla; cerca del borde sí", () => {
    const r = mk("r", 0, 0);
    expect(anchorFor(r, [100, 50])).toBeNull();
    expect(anchorFor(r, [190, 20])).toEqual([0.95, 0.2]);
  });

  it("la punta anclada queda en ese lugar del borde aunque la forma se mueva", () => {
    const scene = new Scene();
    const a = mk("A", 0, 0);
    const b = mk("B", 0, 400);
    const arrow = newElement("arrow", 0, 0, DEFAULT_STYLE);
    scene.setElements([a, b, arrow]);
    setAbsolutePoints(arrow, [[190, 20], [100, 450]]);
    scene.bind(arrow, "start", a, anchorFor(a, [190, 20])); // borde derecho, arriba
    scene.bind(arrow, "end", b, null); // automático
    scene.updateArrow(arrow);
    const abs = () => arrow.points!.map(([x, y]) => [Math.round(arrow.x + x), Math.round(arrow.y + y)]);
    // Sale por el costado derecho de A, a la altura elegida (no del centro de abajo).
    const [sx, sy] = abs()[0];
    expect(sx).toBeGreaterThanOrEqual(200);
    expect(sy).toBeLessThan(50);
    expect(arrow.startBinding).toMatchObject({ elementId: "A", fixedPoint: [0.95, 0.2], lmAnchored: true });
    // Se mueve A: la punta sigue en el mismo lugar relativo de A.
    a.x += 300;
    a.y += 50;
    scene.updateBoundArrows(a);
    const [mx, my] = abs()[0];
    expect(mx).toBeGreaterThanOrEqual(500);
    expect(my).toBeLessThan(100);
    // La punta automática de B apunta hacia la anclada.
    const [ex, ey] = abs().at(-1)!;
    expect(ey).toBeGreaterThan(393);
    expect(ey).toBeLessThan(400); // borde superior de B (400) menos la separación
    expect(ex).toBeGreaterThan(100);
  });

  it("en flechas en codo, sale por el lado elegido", () => {
    const scene = new Scene();
    const a = mk("A", 0, 0);
    const b = mk("B", 500, 300);
    const arrow = newElement("arrow", 0, 0, { ...DEFAULT_STYLE, arrowType: "elbow" });
    scene.setElements([a, b, arrow]);
    setAbsolutePoints(arrow, [[30, 95], [600, 350]]);
    scene.bind(arrow, "start", a, anchorFor(a, [30, 95])); // abajo, a la izquierda
    scene.bind(arrow, "end", b, null);
    scene.updateArrow(arrow);
    const first = [Math.round(arrow.x), Math.round(arrow.y)];
    expect(first).toEqual([30, 104]); // borde inferior (100 + separación 4), x elegida
    const second = arrow.points![1];
    expect(second[0]).toBe(0); // primer tramo vertical, hacia abajo
  });
});

import { trimEndKinks } from "../src/scene";

describe("puntas de flecha sin ganchos", () => {
  it("quita puntos pegados a las puntas pero conserva los demás", () => {
    expect(trimEndKinks([[0, 0], [-190, 40], [-200, 172], [-196, 176]])).toEqual([[0, 0], [-190, 40], [-196, 176]]);
    expect(trimEndKinks([[0, 0], [3, 2], [100, 100], [200, 0]])).toEqual([[0, 0], [100, 100], [200, 0]]);
    expect(trimEndKinks([[0, 0], [5, 5]])).toEqual([[0, 0], [5, 5]]); // una flecha de dos puntos no se toca
  });
});
