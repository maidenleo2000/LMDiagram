import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { parseExcalidraw } from "../src/excalidraw";
import { toDrawio } from "../src/drawio";

const sample = readFileSync(new URL("../ejemplos/flujo-ejemplo.excalidraw", import.meta.url), "utf8");

describe("exportar a draw.io", () => {
  const { elements, files } = parseExcalidraw(sample);
  const xml = toDrawio(elements, files, "#ffffff", "Proceso de pedidos");
  const cell = (id: string) => new RegExp(`<mxCell id="lm-${id}"[^>]*>`).exec(xml)?.[0] ?? "";

  it("genera un archivo mxfile con un diagrama", () => {
    expect(xml.startsWith("<mxfile")).toBe(true);
    expect(xml).toContain('<diagram id="lm-diagram" name="Proceso de pedidos">');
    expect(xml).toContain('<mxCell id="0"/>');
    expect(xml).toContain('<mxCell id="1" parent="0"/>');
    // Cada apertura de mxCell tiene su cierre (o es autocerrada).
    const opens = (xml.match(/<mxCell\b/g) ?? []).length;
    const closes = (xml.match(/<\/mxCell>/g) ?? []).length + (xml.match(/<mxCell\b[^>]*\/>/g) ?? []).length;
    expect(opens).toBe(closes);
  });

  it("formas con su texto, color y estilo a mano", () => {
    const recibir = cell("recibir");
    expect(recibir).toContain('value="Recibir pedido"');
    expect(recibir).toContain("rounded=1;");
    expect(recibir).toContain("fillColor=#a5d8ff;");
    expect(recibir).toContain("sketch=1;");
    expect(recibir).toContain('vertex="1"');
    expect(cell("stock")).toContain("rhombus;");
    expect(cell("inicio")).toContain("ellipse;");
    // El texto contenido no va como celda aparte.
    expect(cell("t-recibir")).toBe("");
  });

  it("flechas conectadas a sus formas, con etiqueta y estilo", () => {
    const a4 = cell("a4");
    expect(a4).toContain('edge="1"');
    expect(a4).toContain('source="lm-stock"');
    expect(a4).toContain('target="lm-proveedor"');
    expect(a4).toContain('value="No"');
    expect(a4).toContain("endArrow=open;");
    expect(cell("a6")).toContain("dashed=1;");
    expect(cell("a6")).toContain("strokeColor=#e03131;");
    expect(xml).toMatch(/<Array as="points"><mxPoint x="480" y="180"\/><\/Array>/); // punto intermedio de a6
  });

  it("imágenes, frames y embebidos también salen", () => {
    expect(cell("logo")).toContain("shape=image;");
    expect(cell("logo")).toContain("image=data:image/png,iVBOR");
    expect(cell("marco")).toContain('value="Diagrama"');
    expect(cell("video")).toContain("link=https://example.com;");
  });
});
