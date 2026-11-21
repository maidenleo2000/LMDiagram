import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseExcalidraw, serializeExcalidraw } from "../src/excalidraw";
import { Scene, center, curveSamples, hitTest, segmentMidpoints, newElement, DEFAULT_STYLE, setAbsolutePoints } from "../src/scene";

const sample = readFileSync(new URL("../ejemplos/flujo-ejemplo.excalidraw", import.meta.url), "utf8");

describe("importar .excalidraw", () => {
  it("conserva los tipos no editables (imagen, frame, embebido) y sus archivos", () => {
    const r = parseExcalidraw(sample);
    expect(r.elements).toHaveLength(24);
    expect(r.ignoredCount).toBe(0);
    expect(r.specialCount).toBe(3);
    expect(r.special).toEqual({ image: 1, frame: 1, embeddable: 1 });
    expect(r.elements.find((e) => e.id === "borrado")).toBeUndefined();
    const logo = r.elements.find((e) => e.id === "logo")!;
    expect(logo.fileId).toBe("file-logo");
    expect(r.files["file-logo"]).toMatchObject({ mimeType: "image/png" });
    // Al guardar se escriben el elemento y su archivo.
    const out = serializeExcalidraw(r.elements, "#ffffff", r.files);
    expect(out.files).toEqual({ "file-logo": r.files["file-logo"] });
    expect(out.elements.find((e) => e.id === "marco")).toMatchObject({ type: "frame", name: "Diagrama" });
    // Sin la imagen, su archivo no se escribe.
    expect(serializeExcalidraw(r.elements.filter((e) => e.id !== "logo"), "#ffffff", r.files).files).toEqual({});
  });

  it("respeta posiciones, colores, texto en contenedores y vínculos de flechas", () => {
    const { elements } = parseExcalidraw(sample);
    const byId = new Map(elements.map((e) => [e.id, e]));
    const recibir = byId.get("recibir")!;
    expect([recibir.x, recibir.y, recibir.width, recibir.height]).toEqual([80, 140, 200, 80]);
    expect(recibir.backgroundColor).toBe("#a5d8ff");
    expect(byId.get("t-recibir")!.containerId).toBe("recibir");
    expect(byId.get("t-recibir")!.text).toBe("Recibir pedido");
    expect(recibir.boundElements).toEqual([
      { type: "text", id: "t-recibir" },
      { type: "arrow", id: "a1" },
      { type: "arrow", id: "a2" },
      { type: "arrow", id: "a6" },
    ]);
    const a4 = byId.get("a4")!;
    expect(a4.startBinding?.elementId).toBe("stock");
    expect(a4.endBinding?.elementId).toBe("proveedor");
    expect(byId.get("a4-label")!.containerId).toBe("a4");
    expect(elements.every((e) => e.frameId === null)).toBe(true);
  });

  it("exportar y volver a importar no pierde información", () => {
    const first = parseExcalidraw(sample);
    const json = JSON.stringify(serializeExcalidraw(first.elements, "#ffffff", first.files));
    const file = JSON.parse(json);
    expect(file.type).toBe("excalidraw");
    expect(file.version).toBe(2);
    const second = parseExcalidraw(json);
    expect(second.specialCount).toBe(3);
    expect(second.files).toEqual(first.files);
    const strip = (els: unknown[]) => els.map((e) => ({ ...(e as object), index: undefined }));
    expect(strip(second.elements)).toEqual(strip(first.elements));
    // Y una segunda vuelta produce exactamente el mismo archivo.
    expect(JSON.stringify(serializeExcalidraw(second.elements, "#ffffff", second.files))).toBe(json);
  });

  it("repara referencias rotas", () => {
    const broken = JSON.stringify({
      type: "excalidraw",
      version: 2,
      elements: [
        { id: "r", type: "rectangle", x: 0, y: 0, width: 100, height: 50, boundElements: [{ id: "fantasma", type: "arrow" }] },
        { id: "t", type: "text", x: 0, y: 0, width: 10, height: 10, text: "hola", containerId: "no-existe" },
        { id: "a", type: "arrow", x: 0, y: 0, width: 10, height: 0, points: [[0, 0], [10, 0]], startBinding: { elementId: "r", focus: 0, gap: 1 }, endBinding: { elementId: "nada", focus: 0, gap: 1 } },
      ],
    });
    const { elements } = parseExcalidraw(broken);
    const [r, t, a] = elements;
    expect(t.containerId).toBeNull();
    expect(a.endBinding).toBeNull();
    expect(r.boundElements).toEqual([{ id: "a", type: "arrow" }]);
  });

  it("rechaza archivos que no son de Excalidraw", () => {
    expect(() => parseExcalidraw("{}")).toThrow(/Excalidraw/);
    expect(() => parseExcalidraw("no es json")).toThrow(/JSON/);
  });
});

describe("flechas vinculadas", () => {
  it("siguen a la forma cuando se mueve", () => {
    const scene = new Scene();
    scene.setElements(parseExcalidraw(sample).elements);
    const proveedor = scene.get("proveedor")!;
    const a4 = scene.get("a4")!;
    proveedor.x += 200;
    proveedor.y += 150;
    scene.updateBoundArrows(proveedor);
    const end: [number, number] = [a4.x + a4.points!.at(-1)![0], a4.y + a4.points!.at(-1)![1]];
    // El extremo queda sobre el borde izquierdo de la forma movida (con la separación de 4).
    expect(end[0]).toBeCloseTo(proveedor.x - 4, 0);
    const [, cy] = center(proveedor);
    expect(Math.abs(end[1] - cy)).toBeLessThan(proveedor.height / 2);
  });
});

describe("flechas curvas", () => {
  it("la curva pasa por los puntos y se puede seleccionar sobre ella", () => {
    const arrow = newElement("arrow", 0, 0, DEFAULT_STYLE);
    setAbsolutePoints(arrow, [[0, 0], [100, -60], [200, 0]]);
    expect(arrow.roundness).toEqual({ type: 2 });
    const samples = curveSamples(arrow.points!);
    expect(samples[8]).toEqual([100, -60]);
    expect(samples.at(-1)).toEqual([200, 0]);
    // Un punto sobre la curva (no sobre la recta entre vértices) toca la flecha.
    const onCurve = samples[4];
    expect(hitTest(arrow, onCurve, 2)).toBe(true);
    expect(hitTest(arrow, [100, 0], 2)).toBe(false);
    // Hay un asa de punto medio por tramo, sobre la curva.
    expect(segmentMidpoints(arrow)).toEqual([samples[4], samples[12]]);
  });

  it("una flecha curva vinculada mantiene su curva al mover la forma", () => {
    const scene = new Scene();
    scene.setElements(parseExcalidraw(sample).elements);
    const a4 = scene.get("a4")!;
    const pts = [[a4.x, a4.y], [330, 300], [a4.x + a4.points![1][0], a4.y + a4.points![1][1]]] as [number, number][];
    setAbsolutePoints(a4, pts);
    const proveedor = scene.get("proveedor")!;
    proveedor.y += 100;
    scene.updateBoundArrows(proveedor);
    expect(a4.points).toHaveLength(3);
    expect(a4.x + a4.points![1][0]).toBeCloseTo(330);
    expect(a4.y + a4.points![1][1]).toBeCloseTo(300);
    const end = [a4.x + a4.points![2][0], a4.y + a4.points![2][1]];
    expect(end[1]).toBeGreaterThan(proveedor.y - 5);
  });
});

describe("frames", () => {
  it("al mover un frame se mueve su contenido y se elige por el borde", () => {
    const scene = new Scene();
    scene.setElements(
      parseExcalidraw(
        JSON.stringify({
          type: "excalidraw",
          version: 2,
          elements: [
            { id: "f", type: "frame", x: 0, y: 0, width: 400, height: 300, name: "Etapa 1" },
            { id: "r", type: "rectangle", x: 50, y: 50, width: 100, height: 60, frameId: "f", boundElements: [{ id: "t", type: "text" }] },
            { id: "t", type: "text", x: 60, y: 60, width: 50, height: 25, text: "A", containerId: "r" },
            { id: "fuera", type: "rectangle", x: 600, y: 0, width: 50, height: 50 },
          ],
        }),
      ).elements,
    );
    expect([...scene.withAttached(["f"])].sort()).toEqual(["f", "r", "t"]);
    // Clic en el medio del frame vacío no lo elige; en el borde o el nombre, sí.
    expect(scene.elementAt([300, 200], 4)).toBeUndefined();
    expect(scene.elementAt([400, 150], 4)?.id).toBe("f");
    expect(scene.elementAt([20, -10], 4)?.id).toBe("f");
    expect(scene.elementAt([80, 70], 4)?.id).toBe("r");
    // Borrar el frame deja su contenido, sin referencia rota.
    scene.deleteIds(new Set(["f"]));
    expect(scene.get("r")!.frameId).toBeNull();
  });
});

describe("flechas en codo", () => {
  it("se enrutan con tramos horizontales y verticales y se reacomodan al mover", () => {
    const scene = new Scene();
    const a = newElement("rectangle", 300, 0, DEFAULT_STYLE);
    Object.assign(a, { id: "A", width: 160, height: 60 });
    const b = newElement("rectangle", 200, 200, DEFAULT_STYLE);
    Object.assign(b, { id: "B", width: 320, height: 60 });
    const arrow = newElement("arrow", 0, 0, { ...DEFAULT_STYLE, arrowType: "elbow" });
    expect(arrow.elbowed).toBe(true);
    scene.setElements([a, b, arrow]);
    setAbsolutePoints(arrow, [[380, 30], [360, 230]]);
    scene.bind(arrow, "start", a);
    scene.bind(arrow, "end", b);
    scene.updateArrow(arrow);
    const abs = () => arrow.points!.map(([x, y]) => [Math.round(arrow.x + x), Math.round(arrow.y + y)]);
    // Sale por abajo de A, baja, cruza en horizontal y entra por arriba de B.
    expect(abs()).toEqual([[380, 64], [380, 130], [360, 130], [360, 196]]);
    const orthogonal = () =>
      arrow.points!.every((p, i, all) => i === 0 || p[0] === all[i - 1][0] || p[1] === all[i - 1][1]);
    expect(orthogonal()).toBe(true);
    expect(arrow.startBinding!.fixedPoint).toEqual([0.5, expect.closeTo(64 / 60, 5)]);
    // B se va lejos a la derecha: ahora sale por el costado.
    b.x = 900;
    b.y = 0;
    scene.updateBoundArrows(b);
    expect(orthogonal()).toBe(true);
    expect(abs()[0]).toEqual([464, 30]);
    expect(abs().at(-1)).toEqual([896, 30]);
  });

  it("evita atravesar otras formas", () => {
    const scene = new Scene();
    const mk = (id: string, x: number, y: number, w: number, h: number) =>
      Object.assign(newElement("rectangle", x, y, DEFAULT_STYLE), { id, width: w, height: h });
    const a = mk("A", 520, 150, 160, 60);
    const nota = mk("nota", 400, 330, 360, 60);
    const c = mk("C", 950, 490, 160, 60);
    const arrow = newElement("arrow", 0, 0, { ...DEFAULT_STYLE, arrowType: "elbow" });
    scene.setElements([a, nota, c, arrow]);
    setAbsolutePoints(arrow, [[600, 180], [1030, 520]]);
    scene.bind(arrow, "start", a);
    scene.bind(arrow, "end", c);
    scene.updateArrow(arrow);
    const abs = arrow.points!.map(([x, y]) => [Math.round(arrow.x + x), Math.round(arrow.y + y)]);
    expect(abs).toEqual([[684, 180], [1030, 180], [1030, 486]]);
  });
});
