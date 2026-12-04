// Exportación al formato de draw.io / diagrams.net (.drawio, XML de mxGraph).
// Cada forma pasa a una celda con estilo equivalente; las flechas, a conectores
// unidos a sus formas; el estilo dibujado a mano usa el modo "sketch" de draw.io.

import type { El, Point } from "./types";
import { absolutePoints, anchorOf, isFrame, isLinear, localBounds } from "./scene";
import { freedrawPath } from "./render";

/** Trazo libre como SVG propio (draw.io no tiene trazo libre). */
function freedrawPathFor(el: El): { svg: string; x: number; y: number; w: number; h: number } {
  const b = localBounds(el);
  const sw = el.strokeWidth * 2;
  const pad = sw;
  const w = b.maxX - b.minX + pad * 2,
    h = b.maxY - b.minY + pad * 2;
  const pts = (el.points ?? []).map(([px, py]) => [px - b.minX + pad, py - b.minY + pad] as Point);
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">` +
    `<path d="${freedrawPath(pts)}" fill="none" stroke="${el.strokeColor}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
  return { svg, x: el.x + b.minX - pad, y: el.y + b.minY - pad, w, h };
}

const HAND_FONT = "fontFamily=Architects Daughter;fontSource=https%3A%2F%2Ffonts.googleapis.com%2Fcss%3Ffamily%3DArchitects%2BDaughter;";

/** Escapa un valor para un atributo XML. */
const attr = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;").replace(/\n/g, "&#10;");

/** Texto de una etiqueta (draw.io la interpreta como HTML con html=1). */
const label = (s: string) =>
  s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/\n/g, "<br>");

const color = (c: string | undefined, fallback = "none") => (!c || c === "transparent" ? fallback : c);
const num = (n: number) => Math.round(n * 100) / 100;

function fontStyle(t: El | undefined): string {
  if (!t) return "";
  const fam = t.fontFamily;
  const family =
    fam === 2 || fam === 6 || fam === 7 ? "fontFamily=Helvetica;" : fam === 3 || fam === 8 ? "fontFamily=Courier New;" : HAND_FONT;
  return `${family}fontSize=${num(t.fontSize ?? 20)};fontColor=${color(t.strokeColor, "#1e1e1e")};`;
}

/** Estilo común: trazo, relleno, boceto, opacidad y rotación. */
function common(el: El): string {
  let s = `strokeColor=${color(el.strokeColor)};strokeWidth=${num(el.strokeWidth)};`;
  if (el.strokeStyle === "dashed") s += "dashed=1;";
  if (el.strokeStyle === "dotted") s += "dashed=1;dashPattern=1 4;";
  if (el.roughness > 0) s += `sketch=1;curveFitting=1;jiggle=${el.roughness >= 2 ? 3 : 2};`;
  if (el.opacity < 100) s += `opacity=${el.opacity};textOpacity=${el.opacity};`;
  if (el.angle) s += `rotation=${num((el.angle * 180) / Math.PI)};`;
  return s;
}

function fill(el: El): string {
  const bg = color(el.backgroundColor);
  if (bg === "none") return "fillColor=none;";
  const style = el.fillStyle === "solid" ? "solid" : el.fillStyle === "cross-hatch" ? "cross-hatch" : el.fillStyle === "zigzag" ? "zigzag" : "hachure";
  return `fillColor=${bg};fillStyle=${style};`;
}

function arrowhead(kind: string | null | undefined, which: "start" | "end"): string {
  const map: Record<string, [string, number]> = {
    arrow: ["open", 0],
    triangle: ["block", 1],
    triangle_outline: ["block", 0],
    dot: ["oval", 1],
    circle: ["oval", 1],
    circle_outline: ["oval", 0],
    bar: ["dash", 0],
    diamond: ["diamond", 1],
    diamond_outline: ["diamond", 0],
  };
  const [shape, filled] = kind ? (map[kind] ?? ["open", 0]) : ["none", 0];
  return `${which}Arrow=${shape};${which}Fill=${filled};`;
}

function geometry(x: number, y: number, w: number, h: number): string {
  return `<mxGeometry x="${num(x)}" y="${num(y)}" width="${num(Math.max(w, 1))}" height="${num(Math.max(h, 1))}" as="geometry"/>`;
}

/** Imagen en línea con el formato que usa draw.io ("data:tipo,base64", sin ";base64"). */
function inlineImage(dataUrl: string): string | null {
  const m = /^data:([^;,]+)(;base64)?,(.*)$/s.exec(dataUrl);
  if (!m) return null;
  const b64 = m[2] ? m[3] : btoa(unescape(encodeURIComponent(decodeURIComponent(m[3]))));
  return `data:${m[1]},${b64}`;
}

/** Punto de conexión (proporción de la forma) donde está la punta de la flecha. */
function constraintAt(shape: El, p: Point): [number, number] {
  const fx = (p[0] - shape.x) / (shape.width || 1),
    fy = (p[1] - shape.y) / (shape.height || 1);
  const c = (v: number) => num(Math.max(0, Math.min(1, v)));
  // Pegarlo al borde más cercano para que draw.io lo tome sobre el perímetro.
  const d = [Math.abs(fx), Math.abs(1 - fx), Math.abs(fy), Math.abs(1 - fy)];
  const i = d.indexOf(Math.min(...d));
  return i === 0 ? [0, c(fy)] : i === 1 ? [1, c(fy)] : i === 2 ? [c(fx), 0] : [c(fx), 1];
}

export function toDrawio(elements: El[], files: Record<string, unknown>, background: string, name: string): string {
  const byId = new Map(elements.map((e) => [e.id, e]));
  const boundText = (el: El) => {
    const ref = el.boundElements?.find((r) => r.type === "text");
    return ref ? byId.get(ref.id) : undefined;
  };
  // Ids de draw.io: los de los elementos, con prefijo (los "0" y "1" son de draw.io).
  const cid = (id: string) => `lm-${id}`;
  const cells: string[] = [];

  for (const el of elements) {
    if (el.type === "text" && el.containerId && byId.has(el.containerId)) continue; // va como etiqueta del contenedor
    const t = boundText(el);
    const value = t ? label(t.originalText ?? t.text ?? "") : "";
    const textAlign = t ? `align=${t.textAlign === "left" ? "left" : t.textAlign === "right" ? "right" : "center"};verticalAlign=${t.verticalAlign === "top" ? "top" : t.verticalAlign === "bottom" ? "bottom" : "middle"};` : "";

    if (el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse") {
      const shape =
        el.type === "diamond" ? "rhombus;" : el.type === "ellipse" ? "ellipse;" : el.roundness ? "rounded=1;arcSize=12;" : "rounded=0;";
      const style = `${shape}whiteSpace=wrap;html=1;${common(el)}${fill(el)}${fontStyle(t)}${textAlign}`;
      cells.push(`<mxCell id="${cid(el.id)}" value="${attr(value)}" style="${attr(style)}" vertex="1" parent="1">${geometry(el.x, el.y, el.width, el.height)}</mxCell>`);
      continue;
    }

    if (el.type === "text") {
      const style = `text;html=1;whiteSpace=wrap;strokeColor=none;fillColor=none;${fontStyle(el)}align=${el.textAlign ?? "left"};verticalAlign=top;spacing=0;${el.opacity < 100 ? `textOpacity=${el.opacity};` : ""}${el.angle ? `rotation=${num((el.angle * 180) / Math.PI)};` : ""}`;
      cells.push(`<mxCell id="${cid(el.id)}" value="${attr(label(el.originalText ?? el.text ?? ""))}" style="${attr(style)}" vertex="1" parent="1">${geometry(el.x, el.y, el.width + 4, el.height)}</mxCell>`);
      continue;
    }

    if (isLinear(el)) {
      const pts = absolutePoints(el);
      if (pts.length < 2) continue;
      const src = el.startBinding ? byId.get(el.startBinding.elementId) : undefined;
      const dst = el.endBinding ? byId.get(el.endBinding.elementId) : undefined;
      let style = `html=1;${common(el)}${fontStyle(t)}`;
      style += el.type === "arrow" ? arrowhead(el.startArrowhead, "start") + arrowhead(el.endArrowhead, "end") : "startArrow=none;endArrow=none;";
      if (el.elbowed) style += "edgeStyle=orthogonalEdgeStyle;rounded=0;";
      else if (el.roundness && pts.length > 2) style += "curved=1;";
      else style += "rounded=0;";
      // Si la punta estaba anclada a un punto elegido (o la flecha es en codo), se conserva ese punto.
      if (src && (el.elbowed || anchorOf(el.startBinding))) {
        const [x, y] = constraintAt(src, pts[0]);
        style += `exitX=${x};exitY=${y};exitDx=0;exitDy=0;`;
      }
      if (dst && (el.elbowed || anchorOf(el.endBinding))) {
        const [x, y] = constraintAt(dst, pts[pts.length - 1]);
        style += `entryX=${x};entryY=${y};entryDx=0;entryDy=0;`;
      }
      // En codo draw.io traza el recorrido; en el resto se pasan los puntos intermedios.
      const mids = el.elbowed ? [] : pts.slice(1, -1);
      const waypoints = mids.length ? `<Array as="points">${mids.map(([x, y]) => `<mxPoint x="${num(x)}" y="${num(y)}"/>`).join("")}</Array>` : "";
      const [sx, sy] = pts[0],
        [tx, ty] = pts[pts.length - 1];
      const links = `${src ? ` source="${cid(src.id)}"` : ""}${dst ? ` target="${cid(dst.id)}"` : ""}`;
      cells.push(
        `<mxCell id="${cid(el.id)}" value="${attr(value)}" style="${attr(style)}" edge="1" parent="1"${links}>` +
          `<mxGeometry relative="1" as="geometry"><mxPoint x="${num(sx)}" y="${num(sy)}" as="sourcePoint"/><mxPoint x="${num(tx)}" y="${num(ty)}" as="targetPoint"/>${waypoints}</mxGeometry></mxCell>`,
      );
      continue;
    }

    if (el.type === "freedraw") {
      // Trazo libre: imagen SVG con el mismo trazo.
      const { svg, x, y, w, h } = freedrawPathFor(el);
      const image = `data:image/svg+xml,${btoa(unescape(encodeURIComponent(svg)))}`;
      const style = `shape=image;html=1;imageAspect=0;aspect=fixed;image=${image};${el.opacity < 100 ? `opacity=${el.opacity};` : ""}`;
      cells.push(`<mxCell id="${cid(el.id)}" value="" style="${attr(style)}" vertex="1" parent="1">${geometry(x, y, w, h)}</mxCell>`);
      continue;
    }

    if (el.type === "image") {
      const file = el.fileId ? (files[el.fileId] as { dataURL?: string } | undefined) : undefined;
      const image = file?.dataURL ? inlineImage(file.dataURL) : null;
      if (image) {
        const style = `shape=image;html=1;imageAspect=0;image=${image};${el.opacity < 100 ? `opacity=${el.opacity};` : ""}${el.angle ? `rotation=${num((el.angle * 180) / Math.PI)};` : ""}`;
        cells.push(`<mxCell id="${cid(el.id)}" value="" style="${attr(style)}" vertex="1" parent="1">${geometry(el.x, el.y, el.width, el.height)}</mxCell>`);
        continue;
      }
    }

    if (isFrame(el)) {
      const style = "rounded=1;arcSize=2;whiteSpace=wrap;html=1;fillColor=none;strokeColor=#a0a4b0;align=left;verticalAlign=bottom;labelPosition=center;verticalLabelPosition=top;fontColor=#6b7180;";
      cells.push(`<mxCell id="${cid(el.id)}" value="${attr(label(el.name || "Frame"))}" style="${attr(style)}" vertex="1" parent="1">${geometry(el.x, el.y, el.width, el.height)}</mxCell>`);
      continue;
    }

    // Otros tipos (embebidos, etc.): recuadro con el tipo y el enlace.
    const text = label(el.link ? `${el.type}\n${el.link}` : el.type);
    const style = `rounded=0;whiteSpace=wrap;html=1;dashed=1;fillColor=#f4f5f8;strokeColor=#a0a4b0;fontColor=#6b7180;${el.link ? `link=${el.link};` : ""}`;
    cells.push(`<mxCell id="${cid(el.id)}" value="${attr(text)}" style="${attr(style)}" vertex="1" parent="1">${geometry(el.x, el.y, el.width, el.height)}</mxCell>`);
  }

  const bg = color(background, "none");
  return (
    `<mxfile host="LM Diagram" agent="LM Diagram" type="device">\n` +
    `  <diagram id="lm-diagram" name="${attr(name || "Página 1")}">\n` +
    `    <mxGraphModel grid="0" gridSize="10" guides="1" tooltips="1" connect="1" arrows="1" fold="1" page="0" pageScale="1" math="0" shadow="0" background="${bg}">\n` +
    `      <root>\n        <mxCell id="0"/>\n        <mxCell id="1" parent="0"/>\n` +
    cells.map((c) => `        ${c}\n`).join("") +
    `      </root>\n    </mxGraphModel>\n  </diagram>\n</mxfile>\n`
  );
}
