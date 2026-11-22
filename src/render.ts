import rough from "roughjs";
import type { Drawable, OpSet, Options } from "roughjs/bin/core";
import type { RoughCanvas } from "roughjs/bin/canvas";
import { SUPPORTED_TYPES, type El, type Point } from "./types";
import { localBounds, boundsOf, isFrame, curveSamples, trimEndKinks, type Box } from "./scene";
import { fontStack } from "./text";

const generator = rough.generator();
const cache = new WeakMap<El, { key: string; drawables: Drawable[] }>();
const roughCanvases = new WeakMap<HTMLCanvasElement, RoughCanvas>();

function roughCanvas(canvas: HTMLCanvasElement): RoughCanvas {
  let rc = roughCanvases.get(canvas);
  if (!rc) {
    rc = rough.canvas(canvas);
    roughCanvases.set(canvas, rc);
  }
  return rc;
}

function dash(el: El): number[] | undefined {
  if (el.strokeStyle === "dashed") return [8, 8 + el.strokeWidth];
  if (el.strokeStyle === "dotted") return [1.5, 6 + el.strokeWidth];
  return undefined;
}

function roughOptions(el: El): Options {
  const filled = el.backgroundColor && el.backgroundColor !== "transparent";
  return {
    seed: el.seed || 1,
    roughness: el.roughness,
    bowing: 1,
    stroke: el.strokeColor === "transparent" ? "none" : el.strokeColor,
    strokeWidth: el.strokeWidth,
    fill: filled ? el.backgroundColor : undefined,
    fillStyle: el.fillStyle,
    fillWeight: el.strokeWidth / 2,
    hachureGap: el.strokeWidth * 4,
    strokeLineDash: dash(el),
    disableMultiStroke: el.strokeStyle !== "solid",
    preserveVertices: el.roughness < 2,
  };
}

function rectanglePath(w: number, h: number, r: number): string {
  return (
    `M ${r} 0 L ${w - r} 0 Q ${w} 0, ${w} ${r} L ${w} ${h - r} Q ${w} ${h}, ${w - r} ${h} ` +
    `L ${r} ${h} Q 0 ${h}, 0 ${h - r} L 0 ${r} Q 0 0, ${r} 0`
  );
}

function cornerRadius(el: El): number {
  const m = Math.min(Math.abs(el.width), Math.abs(el.height));
  if (!el.roundness) return 0;
  if (el.roundness.type === 3) return Math.min(el.roundness.value ?? 32, m * 0.25);
  return m * 0.25;
}

function arrowhead(el: El, pts: Point[], end: "start" | "end", o: Options): Drawable[] {
  const head = end === "end" ? el.endArrowhead : el.startArrowhead;
  if (!head || pts.length < 2) return [];
  // En curvas se usa el trazo tal como se dibuja (no solo el último tramo): la
  // punta sigue la dirección con la que llega la línea. En rectas y en codo, el
  // último tramo (así la punta entra derecha al lado de la forma).
  const curved = !!el.roundness && pts.length > 2;
  const path = curved ? curveSamples(pts, 32) : pts;
  const ordered = end === "end" ? path : [...path].reverse();
  const tip = ordered[ordered.length - 1];
  let total = 0;
  for (let i = 1; i < ordered.length; i++) total += Math.hypot(ordered[i][0] - ordered[i - 1][0], ordered[i][1] - ordered[i - 1][1]);
  if (total < 1e-6) return [];
  const base = head === "arrow" ? 25 : 15;
  const size = Math.min(base, total * 0.4);
  // Punto del trazo a una distancia de la punta parecida al largo de la flecha
  // (en rectas: el punto anterior distinto de la punta).
  let back = ordered[0];
  let walked = 0;
  if (!curved) {
    for (let i = ordered.length - 2; i >= 0; i--) {
      back = ordered[i];
      if (Math.hypot(tip[0] - back[0], tip[1] - back[1]) > 1) break;
    }
  }
  for (let i = curved ? ordered.length - 1 : 0; i > 0; i--) {
    const [ax, ay] = ordered[i],
      [bx, by] = ordered[i - 1];
    const seg = Math.hypot(ax - bx, ay - by);
    if (walked + seg >= size) {
      const t = (size - walked) / seg;
      back = [ax + (bx - ax) * t, ay + (by - ay) * t];
      break;
    }
    walked += seg;
  }
  const len = Math.hypot(tip[0] - back[0], tip[1] - back[1]);
  if (len < 1e-6) return [];
  const ux = (tip[0] - back[0]) / len,
    uy = (tip[1] - back[1]) / len;
  const side = (deg: number): Point => {
    const a = (deg * Math.PI) / 180;
    const rx = ux * Math.cos(a) - uy * Math.sin(a);
    const ry = ux * Math.sin(a) + uy * Math.cos(a);
    return [tip[0] - rx * size, tip[1] - ry * size];
  };
  const line: Options = { ...o, fill: undefined, strokeLineDash: undefined };
  const solid: Options = { ...line, fill: el.strokeColor, fillStyle: "solid" };
  const outline: Options = { ...line, fill: el.backgroundColor === "transparent" ? undefined : el.backgroundColor, fillStyle: "solid" };
  if (head.startsWith("triangle")) {
    return [generator.polygon([tip, side(25), side(-25)], head === "triangle" ? solid : outline)];
  }
  if (head === "bar") {
    const h = size / 2;
    return [generator.linearPath([[tip[0] - uy * h, tip[1] + ux * h], [tip[0] + uy * h, tip[1] - ux * h]], line)];
  }
  if (head.startsWith("dot") || head.startsWith("circle")) {
    const d = size * 0.8;
    return [generator.circle(tip[0] - (ux * d) / 2, tip[1] - (uy * d) / 2, d, head === "circle_outline" ? outline : solid)];
  }
  if (head.startsWith("diamond")) {
    const s = size;
    const mid: Point = [tip[0] - (ux * s) / 2, tip[1] - (uy * s) / 2];
    return [
      generator.polygon(
        [tip, [mid[0] - (uy * s) / 4, mid[1] + (ux * s) / 4], [tip[0] - ux * s, tip[1] - uy * s], [mid[0] + (uy * s) / 4, mid[1] - (ux * s) / 4]],
        head === "diamond" ? solid : outline,
      ),
    ];
  }
  return [generator.linearPath([side(20), tip, side(-20)], line)];
}

function generate(el: El): Drawable[] {
  const o = roughOptions(el);
  const w = el.width,
    h = el.height;
  switch (el.type) {
    case "rectangle": {
      const r = cornerRadius(el);
      return [r > 0 ? generator.path(rectanglePath(w, h, r), o) : generator.rectangle(0, 0, w, h, o)];
    }
    case "diamond":
      return [generator.polygon([[w / 2, 0], [w, h / 2], [w / 2, h], [0, h / 2]], o)];
    case "ellipse":
      return [generator.ellipse(w / 2, h / 2, w, h, o)];
    case "arrow":
    case "line": {
      // En codo los tramos deben quedar rectos; en el resto se quitan ganchos en las puntas.
      const pts = el.elbowed ? el.points ?? [] : trimEndKinks(el.points ?? []);
      if (pts.length < 2) return [];
      const first = pts[0],
        last = pts[pts.length - 1];
      const closed = el.type === "line" && pts.length > 2 && Math.hypot(first[0] - last[0], first[1] - last[1]) < 1;
      const lineOpts = closed ? o : { ...o, fill: undefined };
      const body = el.roundness && pts.length > 2 ? generator.curve(pts, lineOpts) : closed ? generator.polygon(pts, lineOpts) : generator.linearPath(pts, lineOpts);
      return [body, ...arrowhead(el, pts, "start", o), ...arrowhead(el, pts, "end", o)];
    }
    default:
      return [];
  }
}

function drawablesFor(el: El): Drawable[] {
  const key = JSON.stringify([
    el.type, el.width, el.height, el.points, el.strokeColor, el.backgroundColor, el.fillStyle,
    el.strokeWidth, el.strokeStyle, el.roughness, el.roundness, el.seed, el.startArrowhead, el.endArrowhead,
  ]);
  const hit = cache.get(el);
  if (hit && hit.key === key) return hit.drawables;
  const drawables = generate(el);
  cache.set(el, { key, drawables });
  return drawables;
}

export function freedrawPath(pts: Point[]): string {
  if (!pts.length) return "";
  const [x0, y0] = pts[0];
  if (pts.length === 1) return `M ${x0} ${y0} l 0.01 0`;
  let d = `M ${x0} ${y0}`;
  for (let i = 1; i < pts.length - 1; i++) {
    const [x, y] = pts[i];
    const [nx, ny] = pts[i + 1];
    d += ` Q ${x} ${y} ${(x + nx) / 2} ${(y + ny) / 2}`;
  }
  const [lx, ly] = pts[pts.length - 1];
  return `${d} L ${lx} ${ly}`;
}

const freedrawWidth = (el: El) => el.strokeWidth * 2;

function textLines(el: El): string[] {
  return (el.text ?? "").split("\n");
}

function textAnchorX(el: El): number {
  return el.textAlign === "center" ? el.width / 2 : el.textAlign === "right" ? el.width : 0;
}

function transformOrigin(el: El): Point {
  const b = localBounds(el);
  return [(b.minX + b.maxX) / 2, (b.minY + b.maxY) / 2];
}

/** Ids de los textos que son etiquetas de flechas o líneas (llevan fondo). */
export function arrowLabelIds(elements: El[]): Set<string> {
  const linear = new Set(elements.filter((e) => e.type === "arrow" || e.type === "line").map((e) => e.id));
  return new Set(elements.filter((e) => e.type === "text" && e.containerId && linear.has(e.containerId)).map((e) => e.id));
}

const LABEL_PAD = 4;

/**
 * Dibuja un elemento en un contexto ya transformado a coordenadas de escena.
 * `labelBackground` tapa la flecha detrás de su etiqueta.
 */
export function drawElement(ctx: CanvasRenderingContext2D, el: El, labelBackground?: string): void {
  ctx.save();
  if (labelBackground && el.type === "text") {
    ctx.fillStyle = labelBackground === "transparent" ? "#ffffff" : labelBackground;
    ctx.fillRect(el.x - LABEL_PAD, el.y, el.width + LABEL_PAD * 2, el.height);
  }
  ctx.globalAlpha *= Math.max(0, Math.min(1, el.opacity / 100));
  const [cx, cy] = transformOrigin(el);
  ctx.translate(el.x + cx, el.y + cy);
  if (el.angle) ctx.rotate(el.angle);
  ctx.translate(-cx, -cy);
  if (el.type === "text") {
    const size = el.fontSize ?? 20;
    const lh = size * (el.lineHeight ?? 1.25);
    ctx.font = `${size}px ${fontStack(el.fontFamily)}`;
    ctx.fillStyle = el.strokeColor;
    ctx.textAlign = (el.textAlign as CanvasTextAlign) || "left";
    ctx.textBaseline = "middle";
    const x = textAnchorX(el);
    textLines(el).forEach((line, i) => ctx.fillText(line, x, i * lh + lh / 2));
  } else if (el.type === "freedraw") {
    ctx.strokeStyle = el.strokeColor;
    ctx.lineWidth = freedrawWidth(el);
    ctx.lineCap = "round";
    ctx.lineJoin = "round";
    ctx.stroke(new Path2D(freedrawPath(el.points ?? [])));
  } else if (!SUPPORTED_TYPES.has(el.type)) {
    drawSpecial(ctx, el);
  } else {
    const rc = roughCanvas(ctx.canvas as HTMLCanvasElement);
    for (const d of drawablesFor(el)) rc.draw(d);
  }
  ctx.restore();
}

// ---------------------------------------------------------------- imágenes, frames y otros tipos

// Imágenes del dibujo (sección "files" del .excalidraw), por fileId.
const images = new Map<string, { url: string; img: HTMLImageElement }>();
let onImageLoad: () => void = () => undefined;

/** Se llama cuando termina de cargar una imagen (para redibujar). */
export function setImageLoadHandler(fn: () => void): void {
  onImageLoad = fn;
}

/** Registra las imágenes de un dibujo para poder dibujarlas. */
export function registerFiles(files: Record<string, unknown>): void {
  for (const [id, f] of Object.entries(files)) {
    const url = (f as { dataURL?: unknown } | null)?.dataURL;
    if (typeof url !== "string" || images.get(id)?.url === url) continue;
    const img = new Image();
    img.onload = () => onImageLoad();
    img.src = url;
    images.set(id, { url, img });
  }
}

async function imagesReady(elements: El[]): Promise<void> {
  await Promise.all(
    elements.map((el) => {
      const img = el.fileId ? images.get(el.fileId)?.img : undefined;
      return img ? img.decode().catch(() => undefined) : undefined;
    }),
  );
}

const SPECIAL_FONT = '13px "Segoe UI", Arial, sans-serif';
const typeLabel = (el: El) => (el.type === "image" ? "imagen" : el.type);

function drawSpecial(ctx: CanvasRenderingContext2D, el: El): void {
  const w = el.width,
    h = el.height;
  if (el.type === "image") {
    const img = el.fileId ? images.get(el.fileId)?.img : undefined;
    if (img?.complete && img.naturalWidth) {
      const [sx, sy] = el.scale ?? [1, 1];
      ctx.save();
      ctx.translate(sx < 0 ? w : 0, sy < 0 ? h : 0);
      ctx.scale(sx < 0 ? -1 : 1, sy < 0 ? -1 : 1);
      const c = el.crop;
      if (c && c.naturalWidth && c.naturalHeight) {
        const kx = img.naturalWidth / c.naturalWidth,
          ky = img.naturalHeight / c.naturalHeight;
        ctx.drawImage(img, c.x * kx, c.y * ky, c.width * kx, c.height * ky, 0, 0, w, h);
      } else {
        ctx.drawImage(img, 0, 0, w, h);
      }
      ctx.restore();
      return;
    }
  }
  if (isFrame(el)) {
    ctx.strokeStyle = "#a0a4b0";
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.roundRect(0, 0, w, h, 8);
    ctx.stroke();
    ctx.fillStyle = "#6b7180";
    ctx.font = SPECIAL_FONT;
    ctx.textAlign = "left";
    ctx.textBaseline = "bottom";
    ctx.fillText(el.name || (el.type === "magicframe" ? "AI Frame" : "Frame"), 0, -6, Math.max(w, 40));
    return;
  }
  // Imagen sin datos o tipo embebido: recuadro con el tipo (y el enlace, si hay).
  ctx.fillStyle = "#f4f5f8";
  ctx.strokeStyle = "#a0a4b0";
  ctx.lineWidth = 1;
  ctx.setLineDash([6, 4]);
  ctx.fillRect(0, 0, w, h);
  ctx.strokeRect(0, 0, w, h);
  ctx.setLineDash([]);
  ctx.fillStyle = "#6b7180";
  ctx.font = SPECIAL_FONT;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText(typeLabel(el), w / 2, h / 2 - (el.link ? 9 : 0), Math.max(w - 8, 10));
  if (el.link) ctx.fillText(el.link, w / 2, h / 2 + 9, Math.max(w - 8, 10));
}

function specialToSvg(el: El): string {
  const w = el.width,
    h = el.height;
  const url = el.type === "image" && el.fileId ? images.get(el.fileId)?.url : undefined;
  if (url) {
    const [sx, sy] = el.scale ?? [1, 1];
    const flip = sx < 0 || sy < 0 ? ` transform="translate(${sx < 0 ? w : 0} ${sy < 0 ? h : 0}) scale(${sx < 0 ? -1 : 1} ${sy < 0 ? -1 : 1})"` : "";
    const c = el.crop;
    const image =
      c && c.naturalWidth && c.naturalHeight
        ? `<svg width="${w}" height="${h}" viewBox="${c.x} ${c.y} ${c.width} ${c.height}" preserveAspectRatio="none"><image href="${url}" width="${c.naturalWidth}" height="${c.naturalHeight}" preserveAspectRatio="none"/></svg>`
        : `<image href="${url}" width="${w}" height="${h}" preserveAspectRatio="none"/>`;
    return `<g${flip}>${image}</g>`;
  }
  const font = `font-family="Segoe UI, Arial, sans-serif" font-size="13" fill="#6b7180"`;
  if (isFrame(el)) {
    const name = el.name || (el.type === "magicframe" ? "AI Frame" : "Frame");
    return `<rect width="${w}" height="${h}" rx="8" fill="none" stroke="#a0a4b0"/><text x="0" y="-6" ${font}>${escapeXml(name)}</text>`;
  }
  const link = el.link ? `<text x="${w / 2}" y="${h / 2 + 9}" text-anchor="middle" dominant-baseline="central" ${font}>${escapeXml(el.link)}</text>` : "";
  return (
    `<rect width="${w}" height="${h}" fill="#f4f5f8" stroke="#a0a4b0" stroke-dasharray="6 4"/>` +
    `<text x="${w / 2}" y="${h / 2 - (el.link ? 9 : 0)}" text-anchor="middle" dominant-baseline="central" ${font}>${escapeXml(typeLabel(el))}</text>${link}`
  );
}

// ---------------------------------------------------------------- exportar

function escapeXml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);
}

function setToSvg(set: OpSet, o: Options): string {
  const d = generator.opsToPath(set, 2);
  if (set.type === "fillPath") return `<path d="${d}" fill="${o.fill}" stroke="none"/>`;
  if (set.type === "fillSketch") {
    const w = (o.fillWeight ?? -1) < 0 ? (o.strokeWidth ?? 1) / 2 : o.fillWeight;
    return `<path d="${d}" fill="none" stroke="${o.fill}" stroke-width="${w}"/>`;
  }
  const dashAttr = o.strokeLineDash ? ` stroke-dasharray="${o.strokeLineDash.join(" ")}"` : "";
  return `<path d="${d}" fill="none" stroke="${o.stroke}" stroke-width="${o.strokeWidth}" stroke-linecap="round"${dashAttr}/>`;
}

function elementToSvg(el: El, ox: number, oy: number, labelBackground?: string): string {
  const [cx, cy] = transformOrigin(el);
  const deg = (el.angle * 180) / Math.PI;
  const transform = `translate(${el.x + cx - ox} ${el.y + cy - oy}) rotate(${deg}) translate(${-cx} ${-cy})`;
  let body = "";
  if (el.type === "text") {
    const size = el.fontSize ?? 20;
    const lh = size * (el.lineHeight ?? 1.25);
    const anchor = el.textAlign === "center" ? "middle" : el.textAlign === "right" ? "end" : "start";
    const x = textAnchorX(el);
    body = textLines(el)
      .map(
        (line, i) =>
          `<text x="${x}" y="${i * lh + lh / 2}" font-family='${fontStack(el.fontFamily)}' font-size="${size}" fill="${el.strokeColor}" text-anchor="${anchor}" dominant-baseline="central" xml:space="preserve">${escapeXml(line)}</text>`,
      )
      .join("");
  } else if (el.type === "freedraw") {
    body = `<path d="${freedrawPath(el.points ?? [])}" fill="none" stroke="${el.strokeColor}" stroke-width="${freedrawWidth(el)}" stroke-linecap="round" stroke-linejoin="round"/>`;
  } else if (!SUPPORTED_TYPES.has(el.type)) {
    body = specialToSvg(el);
  } else {
    for (const d of drawablesFor(el)) for (const set of d.sets) body += setToSvg(set, d.options);
  }
  const label = labelBackground
    ? `<rect x="${el.x - LABEL_PAD - ox}" y="${el.y - oy}" width="${el.width + LABEL_PAD * 2}" height="${el.height}" fill="${labelBackground === "transparent" ? "#ffffff" : labelBackground}"/>`
    : "";
  return `${label}<g transform="${transform}" opacity="${el.opacity / 100}">${body}</g>`;
}

const EXPORT_PADDING = 20;

function exportBox(elements: El[]): Box {
  const b = boundsOf(elements) ?? { minX: 0, minY: 0, maxX: 100, maxY: 100 };
  return { minX: b.minX - EXPORT_PADDING, minY: b.minY - EXPORT_PADDING, maxX: b.maxX + EXPORT_PADDING, maxY: b.maxY + EXPORT_PADDING };
}

export function exportSvg(elements: El[], background: string): string {
  const b = exportBox(elements);
  const w = Math.ceil(b.maxX - b.minX),
    h = Math.ceil(b.maxY - b.minY);
  const bg = background && background !== "transparent" ? `<rect width="100%" height="100%" fill="${background}"/>` : "";
  const labels = arrowLabelIds(elements);
  const body = elements
    .map((el) => elementToSvg(el, b.minX, b.minY, labels.has(el.id) ? background : undefined))
    .join("\n");
  return `<?xml version="1.0" encoding="UTF-8"?>\n<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}">\n<!-- Generado con LM Diagram -->\n${bg}\n${body}\n</svg>\n`;
}

export async function exportPng(elements: El[], background: string, scale = 2): Promise<Blob> {
  await imagesReady(elements);
  const b = exportBox(elements);
  const canvas = document.createElement("canvas");
  canvas.width = Math.ceil((b.maxX - b.minX) * scale);
  canvas.height = Math.ceil((b.maxY - b.minY) * scale);
  const ctx = canvas.getContext("2d")!;
  if (background && background !== "transparent") {
    ctx.fillStyle = background;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
  }
  ctx.scale(scale, scale);
  ctx.translate(-b.minX, -b.minY);
  const labels = arrowLabelIds(elements);
  for (const el of elements) drawElement(ctx, el, labels.has(el.id) ? background : undefined);
  return new Promise((resolve, reject) =>
    canvas.toBlob((blob) => (blob ? resolve(blob) : reject(new Error("No se pudo generar el PNG"))), "image/png"),
  );
}
