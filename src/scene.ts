import { SUPPORTED_TYPES, type Binding, type El, type ElementType, type Point } from "./types";
import { measureText, wrapText } from "./text";

export const BINDABLE: ReadonlySet<string> = new Set(["rectangle", "diamond", "ellipse", "text", "image", "embeddable", "iframe"]);
export const TEXT_PADDING = 5;
export const BINDING_GAP = 4;

export const isLinear = (el: El) => el.type === "arrow" || el.type === "line";
export const hasPoints = (el: El) => isLinear(el) || el.type === "freedraw";
/** Tipo que LM Diagram edita (los demás solo se muestran, mueven y conservan). */
export const isEditable = (el: El) => SUPPORTED_TYPES.has(el.type);
export const isFrame = (el: El) => el.type === "frame" || el.type === "magicframe";
/** Alto de la zona del nombre, encima del frame (en unidades de escena). */
export const FRAME_LABEL_HEIGHT = 22;

export const isShape = (el: El) =>
  el.type === "rectangle" || el.type === "diamond" || el.type === "ellipse";

const ID_CHARS = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz_-";

export function randomId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(21));
  let id = "";
  for (const b of bytes) id += ID_CHARS[b & 63];
  return id;
}

export const randomSeed = () => Math.floor(Math.random() * 2 ** 31);

/** Marca un elemento como modificado (igual que Excalidraw: version y nonce). */
export function bump(el: El): void {
  el.version = (el.version || 0) + 1;
  el.versionNonce = randomSeed();
  el.updated = Date.now();
}

export type ArrowType = "sharp" | "round" | "elbow";

export const arrowTypeOf = (el: El): ArrowType => (el.elbowed ? "elbow" : el.roundness ? "round" : "sharp");

export interface Style {
  strokeColor: string;
  backgroundColor: string;
  fillStyle: string;
  strokeWidth: number;
  strokeStyle: string;
  roughness: number;
  opacity: number;
  fontSize: number;
  fontFamily: number;
  textAlign: string;
  roundness: boolean;
  /** Tipo de flecha: recta, curva (al doblarla) o en codo (ángulos rectos). */
  arrowType: ArrowType;
  startArrowhead: string | null;
  endArrowhead: string | null;
}

export const DEFAULT_STYLE: Style = {
  strokeColor: "#1e1e1e",
  backgroundColor: "transparent",
  fillStyle: "solid",
  strokeWidth: 2,
  strokeStyle: "solid",
  roughness: 1,
  opacity: 100,
  fontSize: 20,
  fontFamily: 1,
  textAlign: "left",
  roundness: true,
  arrowType: "round",
  startArrowhead: null,
  endArrowhead: "arrow",
};

export function newElement(type: ElementType, x: number, y: number, style: Style): El {
  const el: El = {
    id: randomId(),
    type,
    x,
    y,
    width: 0,
    height: 0,
    angle: 0,
    strokeColor: style.strokeColor,
    backgroundColor: type === "text" || type === "arrow" ? "transparent" : style.backgroundColor,
    fillStyle: style.fillStyle,
    strokeWidth: style.strokeWidth,
    strokeStyle: style.strokeStyle,
    roughness: style.roughness,
    opacity: style.opacity,
    groupIds: [],
    frameId: null,
    roundness: null,
    seed: randomSeed(),
    version: 1,
    versionNonce: randomSeed(),
    isDeleted: false,
    boundElements: null,
    updated: Date.now(),
    link: null,
    locked: false,
  };
  if (style.roundness) {
    if (type === "rectangle" || type === "diamond") el.roundness = { type: 3 };
    if (type === "line") el.roundness = { type: 2 };
  }
  if (type === "arrow") {
    el.roundness = style.arrowType === "round" ? { type: 2 } : null;
    el.elbowed = style.arrowType === "elbow";
  }
  if (type === "text") {
    Object.assign(el, {
      text: "",
      originalText: "",
      fontSize: style.fontSize,
      fontFamily: style.fontFamily,
      textAlign: style.textAlign,
      verticalAlign: "top",
      containerId: null,
      lineHeight: 1.25,
      autoResize: true,
    });
  }
  if (type === "arrow" || type === "line") {
    Object.assign(el, {
      points: [
        [0, 0],
        [0, 0],
      ],
      lastCommittedPoint: null,
      startBinding: null,
      endBinding: null,
      startArrowhead: type === "arrow" ? style.startArrowhead : null,
      endArrowhead: type === "arrow" ? style.endArrowhead : null,
    });
  }
  if (type === "freedraw") {
    Object.assign(el, { points: [[0, 0]], pressures: [], simulatePressure: true, lastCommittedPoint: null });
  }
  return el;
}

// ---------------------------------------------------------------- geometría

export interface Box {
  minX: number;
  minY: number;
  maxX: number;
  maxY: number;
}

/** Caja del elemento en coordenadas locales (relativas a x, y; sin rotar). */
export function localBounds(el: El): Box {
  if (hasPoints(el) && el.points && el.points.length) {
    let minX = Infinity,
      minY = Infinity,
      maxX = -Infinity,
      maxY = -Infinity;
    for (const [px, py] of el.points) {
      minX = Math.min(minX, px);
      minY = Math.min(minY, py);
      maxX = Math.max(maxX, px);
      maxY = Math.max(maxY, py);
    }
    return { minX, minY, maxX, maxY };
  }
  return { minX: 0, minY: 0, maxX: el.width, maxY: el.height };
}

export function rotatePoint([x, y]: Point, [cx, cy]: Point, angle: number): Point {
  if (!angle) return [x, y];
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  return [cx + (x - cx) * cos - (y - cy) * sin, cy + (x - cx) * sin + (y - cy) * cos];
}

export function center(el: El): Point {
  const b = localBounds(el);
  return [el.x + (b.minX + b.maxX) / 2, el.y + (b.minY + b.maxY) / 2];
}

/** Punto de escena -> coordenadas locales del elemento (deshaciendo la rotación). */
export function toLocal(el: El, p: Point): Point {
  const [x, y] = rotatePoint(p, center(el), -el.angle);
  return [x - el.x, y - el.y];
}

/** Caja alineada a los ejes en coordenadas de escena (incluye rotación). */
export function sceneBounds(el: El): Box {
  const b = localBounds(el);
  const c = center(el);
  const corners: Point[] = hasPoints(el)
    ? drawnPoints(el).map(([px, py]) => [el.x + px, el.y + py])
    : [
        [el.x + b.minX, el.y + b.minY],
        [el.x + b.maxX, el.y + b.minY],
        [el.x + b.maxX, el.y + b.maxY],
        [el.x + b.minX, el.y + b.maxY],
      ];
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const corner of corners) {
    const [x, y] = rotatePoint(corner, c, el.angle);
    box.minX = Math.min(box.minX, x);
    box.minY = Math.min(box.minY, y);
    box.maxX = Math.max(box.maxX, x);
    box.maxY = Math.max(box.maxY, y);
  }
  return box;
}

export const CURVE_STEPS = 8;

/**
 * Muestras de la curva que pasa por `pts`, igual a la que dibuja Rough.js
 * (Catmull-Rom convertida a Bézier). El tramo i ocupa las muestras
 * i*CURVE_STEPS .. (i+1)*CURVE_STEPS.
 */
export function curveSamples(pts: Point[], steps = CURVE_STEPS): Point[] {
  if (pts.length < 3) return pts;
  const out: Point[] = [pts[0]];
  for (let i = 0; i < pts.length - 1; i++) {
    const p0 = pts[i - 1] ?? pts[i],
      p1 = pts[i],
      p2 = pts[i + 1],
      p3 = pts[i + 2] ?? p2;
    const b1: Point = [p1[0] + (p2[0] - p0[0]) / 6, p1[1] + (p2[1] - p0[1]) / 6];
    const b2: Point = [p2[0] - (p3[0] - p1[0]) / 6, p2[1] - (p3[1] - p1[1]) / 6];
    for (let s = 1; s <= steps; s++) {
      const t = s / steps,
        u = 1 - t;
      const a = u * u * u,
        b = 3 * u * u * t,
        c = 3 * u * t * t,
        d = t * t * t;
      out.push([a * p1[0] + b * b1[0] + c * b2[0] + d * p2[0], a * p1[1] + b * b1[1] + c * b2[1] + d * p2[1]]);
    }
  }
  return out;
}

/**
 * Quita puntos intermedios pegados a una punta (a menos de `min`): hacen que el
 * trazo termine con un gancho y la punta de flecha se vea torcida.
 */
export function trimEndKinks(pts: Point[], min = 12): Point[] {
  const out = pts.slice();
  const d = (a: Point, b: Point) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  while (out.length > 2 && d(out[out.length - 1], out[out.length - 2]) < min) out.splice(out.length - 2, 1);
  while (out.length > 2 && d(out[0], out[1]) < min) out.splice(1, 1);
  return out;
}

/** ¿La línea o flecha se dibuja curva? (redondeada y con puntos intermedios). */
export const isCurved = (el: El) => isLinear(el) && !!el.roundness && (el.points?.length ?? 0) > 2;

/** Puntos (locales) del trazo tal como se ve: la curva muestreada o los vértices. */
export function drawnPoints(el: El): Point[] {
  const pts = el.points ?? [];
  return isCurved(el) ? curveSamples(pts) : pts;
}

/** Punto medio visible de cada tramo (asas para curvar), en coordenadas de escena. */
export function segmentMidpoints(el: El): Point[] {
  const pts = absolutePoints(el);
  if (isCurved(el)) {
    const samples = curveSamples(pts);
    return pts.slice(1).map((_, i) => samples[i * CURVE_STEPS + CURVE_STEPS / 2]);
  }
  return pts.slice(1).map((q, i) => [(pts[i][0] + q[0]) / 2, (pts[i][1] + q[1]) / 2]);
}

export function boundsOf(elements: El[]): Box | null {
  if (!elements.length) return null;
  const box: Box = { minX: Infinity, minY: Infinity, maxX: -Infinity, maxY: -Infinity };
  for (const el of elements) {
    const b = sceneBounds(el);
    box.minX = Math.min(box.minX, b.minX);
    box.minY = Math.min(box.minY, b.minY);
    box.maxX = Math.max(box.maxX, b.maxX);
    box.maxY = Math.max(box.maxY, b.maxY);
  }
  return box;
}

export function distToSegment(p: Point, a: Point, b: Point): number {
  const dx = b[0] - a[0],
    dy = b[1] - a[1];
  const len2 = dx * dx + dy * dy;
  let t = len2 ? ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / len2 : 0;
  t = Math.max(0, Math.min(1, t));
  return Math.hypot(p[0] - (a[0] + t * dx), p[1] - (a[1] + t * dy));
}

/** ¿El punto toca el elemento? (interior o a menos de `tol` del borde). */
export function hitTest(el: El, p: Point, tol: number): boolean {
  const [lx, ly] = toLocal(el, p);
  const w = el.width,
    h = el.height;
  if (isFrame(el)) {
    // Un frame se elige por su borde o por su nombre, no por su interior.
    const inside = lx >= -tol && ly >= -tol && lx <= w + tol && ly <= h + tol;
    const deep = lx > tol && ly > tol && lx < w - tol && ly < h - tol;
    const onLabel = lx >= 0 && lx <= Math.min(w, 240) && ly >= -FRAME_LABEL_HEIGHT && ly < 0;
    return (inside && !deep) || onLabel;
  }
  switch (el.type) {
    case "rectangle":
    case "text":
      return lx >= -tol && ly >= -tol && lx <= w + tol && ly <= h + tol;
    case "ellipse": {
      const rx = w / 2 + tol,
        ry = h / 2 + tol;
      return ((lx - w / 2) / rx) ** 2 + ((ly - h / 2) / ry) ** 2 <= 1;
    }
    case "diamond":
      return Math.abs(lx - w / 2) / (w / 2 + tol) + Math.abs(ly - h / 2) / (h / 2 + tol) <= 1;
    default: {
      if (!hasPoints(el)) return lx >= -tol && ly >= -tol && lx <= w + tol && ly <= h + tol;
      const pts = drawnPoints(el);
      const t = tol + el.strokeWidth / 2;
      if (pts.length === 1) return Math.hypot(lx - pts[0][0], ly - pts[0][1]) <= t;
      for (let i = 1; i < pts.length; i++) {
        if (distToSegment([lx, ly], pts[i - 1], pts[i]) <= t) return true;
      }
      return false;
    }
  }
}

/** Punto del borde de `shape` en la dirección de `toward`, separado `gap`. */
export function boundaryPoint(shape: El, toward: Point, gap: number): Point {
  const c = center(shape);
  let [dx, dy] = rotatePoint(toward, c, -shape.angle);
  dx -= c[0];
  dy -= c[1];
  if (Math.hypot(dx, dy) < 1e-6) {
    dx = 1;
    dy = 0;
  }
  const hw = Math.max(shape.width / 2, 1e-6),
    hh = Math.max(shape.height / 2, 1e-6);
  let t: number;
  if (shape.type === "ellipse") t = 1 / Math.sqrt((dx / hw) ** 2 + (dy / hh) ** 2);
  else if (shape.type === "diamond") t = 1 / (Math.abs(dx) / hw + Math.abs(dy) / hh);
  else t = 1 / Math.max(Math.abs(dx) / hw, Math.abs(dy) / hh);
  const len = Math.hypot(dx, dy);
  const px = c[0] + dx * t + (dx / len) * gap;
  const py = c[1] + dy * t + (dy / len) * gap;
  return rotatePoint([px, py], c, shape.angle);
}

export function absolutePoints(el: El): Point[] {
  const c = center(el);
  return (el.points ?? []).map(([px, py]) => rotatePoint([el.x + px, el.y + py], c, el.angle));
}

/** Guarda puntos absolutos: el primero pasa a ser el origen [0, 0]. */
export function setAbsolutePoints(el: El, pts: Point[]): void {
  const [ox, oy] = pts[0];
  el.x = ox;
  el.y = oy;
  el.angle = 0;
  el.points = pts.map(([x, y]) => [x - ox, y - oy]);
  updatePointsSize(el);
}

export function updatePointsSize(el: El): void {
  const b = localBounds(el);
  el.width = b.maxX - b.minX;
  el.height = b.maxY - b.minY;
}

export function linearMidpoint(el: El): Point {
  const pts = absolutePoints(el);
  const n = pts.length;
  if (n % 2 === 1) return pts[(n - 1) / 2];
  const a = pts[n / 2 - 1],
    b = pts[n / 2];
  return [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
}

// ---------------------------------------------------------------- flechas en codo

/** Eje dominante (unitario) de `from` hacia `to`. */
export function axisToward(from: Point, to: Point): Point {
  const dx = to[0] - from[0],
    dy = to[1] - from[1];
  if (Math.abs(dx) >= Math.abs(dy)) return [dx < 0 ? -1 : 1, 0];
  return [0, dy < 0 ? -1 : 1];
}

/** Punto medio del lado de `shape` que mira hacia `toward` (más `gap`) y su normal hacia afuera. */
export function sideAttach(shape: El, toward: Point, gap: number): [Point, Point] {
  const [cx, cy] = center(shape);
  const hw = Math.max(shape.width / 2, 1e-6),
    hh = Math.max(shape.height / 2, 1e-6);
  const dx = (toward[0] - cx) / hw,
    dy = (toward[1] - cy) / hh;
  const n: Point = Math.abs(dx) >= Math.abs(dy) ? [dx < 0 ? -1 : 1, 0] : [0, dy < 0 ? -1 : 1];
  return [[cx + n[0] * (hw + gap), cy + n[1] * (hh + gap)], n];
}

/** Punto medio del lado de `shape` con normal `n` (unitaria en un eje), más `gap`. */
/**
 * Punto elegido por el usuario para conectar una flecha, como proporción de la
 * forma ([0,0] arriba a la izquierda, [1,1] abajo a la derecha). Si se suelta
 * en la zona central, devuelve null: la flecha se acomoda sola.
 */
export function anchorFor(shape: El, p: Point): [number, number] | null {
  const [lx, ly] = toLocal(shape, p);
  const nx = lx / (shape.width || 1),
    ny = ly / (shape.height || 1);
  if (Math.abs(nx - 0.5) < 0.25 && Math.abs(ny - 0.5) < 0.25) return null;
  const clamp = (v: number) => Math.round(Math.max(-0.25, Math.min(1.25, v)) * 10000) / 10000;
  return [clamp(nx), clamp(ny)];
}

/** Binding anclado por el usuario a un punto de la forma. */
export function anchorOf(b: Binding | null | undefined): [number, number] | null {
  const fp = b?.fixedPoint;
  return b?.lmAnchored === true && Array.isArray(fp) && fp.length === 2 && fp.every((v) => typeof v === "number")
    ? [fp[0] as number, fp[1] as number]
    : null;
}

/**
 * Punto del borde donde queda la punta anclada: en formas rectas, el punto del
 * borde más cercano al elegido; en elipses y rombos, el borde en esa dirección.
 */
export function anchorPoint(shape: El, fp: [number, number], gap: number): Point {
  if (shape.type !== "ellipse" && shape.type !== "diamond") {
    return rotatePoint(anchorOnSide(shape, fp, gap)[0], center(shape), shape.angle);
  }
  const target = rotatePoint([shape.x + fp[0] * shape.width, shape.y + fp[1] * shape.height], center(shape), shape.angle);
  return boundaryPoint(shape, target, gap);
}

/** Para flechas en codo: lado más cercano al punto anclado, y ese punto sobre ese lado. */
export function anchorOnSide(shape: El, fp: [number, number], gap: number): [Point, Point] {
  const [fx, fy] = [Math.max(0, Math.min(1, fp[0])), Math.max(0, Math.min(1, fp[1]))];
  const sides: [number, Point][] = [
    [fx, [-1, 0]],
    [1 - fx, [1, 0]],
    [fy, [0, -1]],
    [1 - fy, [0, 1]],
  ];
  sides.sort((a, b) => a[0] - b[0]);
  const n = sides[0][1];
  const x = n[0] === 0 ? shape.x + fx * shape.width : n[0] < 0 ? shape.x - gap : shape.x + shape.width + gap;
  const y = n[1] === 0 ? shape.y + fy * shape.height : n[1] < 0 ? shape.y - gap : shape.y + shape.height + gap;
  return [[x, y], n];
}

export function attachOnSide(shape: El, n: Point, gap: number): Point {
  const [cx, cy] = center(shape);
  return [cx + n[0] * (shape.width / 2 + gap), cy + n[1] * (shape.height / 2 + gap)];
}

/** ¿El tramo horizontal o vertical a-b pasa por dentro de la caja? */
function segmentHitsBox(a: Point, b: Point, box: Box): boolean {
  const m = 2;
  return (
    Math.max(a[0], b[0]) > box.minX + m &&
    Math.min(a[0], b[0]) < box.maxX - m &&
    Math.max(a[1], b[1]) > box.minY + m &&
    Math.min(a[1], b[1]) < box.maxY - m
  );
}

/** Puntaje de un recorrido en codo: menor es mejor. */
function scoreRoute(
  route: Point[],
  hs: Point,
  he: Point,
  obstacles: { id: string; box: Box }[],
  startId?: string,
  endId?: string,
): number {
  let score = 0;
  const n = route.length;
  for (let i = 1; i < n; i++) {
    const a = route[i - 1],
      b = route[i];
    score += Math.abs(b[0] - a[0]) + Math.abs(b[1] - a[1]);
    for (const o of obstacles) {
      // El primer tramo sale de la forma de origen y el último entra a la de destino.
      if ((o.id === startId && i === 1) || (o.id === endId && i === n - 1)) continue;
      if (segmentHitsBox(a, b, o.box)) score += 10000;
    }
  }
  // Debe salir hacia afuera del lado elegido y llegar desde afuera del lado de destino.
  const [a, b] = [route[0], route[1]];
  if ((b[0] - a[0]) * hs[0] + (b[1] - a[1]) * hs[1] < 0) score += 5000;
  const [c, d] = [route[n - 2], route[n - 1]];
  if ((d[0] - c[0]) * he[0] + (d[1] - c[1]) * he[1] > 0) score += 5000;
  return score + (n - 2) * 60;
}

/** Recorrido ortogonal de p (saliendo por hs) a q (llegando desde he). */
export function elbowRoute(p: Point, hs: Point, q: Point, he: Point): Point[] {
  const horizontalStart = hs[0] !== 0,
    horizontalEnd = he[0] !== 0;
  let route: Point[];
  if (horizontalStart && horizontalEnd) {
    const mx = (p[0] + q[0]) / 2;
    route = [p, [mx, p[1]], [mx, q[1]], q];
  } else if (!horizontalStart && !horizontalEnd) {
    const my = (p[1] + q[1]) / 2;
    route = [p, [p[0], my], [q[0], my], q];
  } else if (horizontalStart) {
    route = [p, [q[0], p[1]], q];
  } else {
    route = [p, [p[0], q[1]], q];
  }
  // Quitar puntos repetidos y los que quedan en medio de un tramo recto.
  const out: Point[] = [];
  for (const pt of route) {
    const last = out[out.length - 1];
    if (last && Math.abs(last[0] - pt[0]) < 0.5 && Math.abs(last[1] - pt[1]) < 0.5) continue;
    const prev = out[out.length - 2];
    if (prev && last && ((Math.abs(prev[0] - last[0]) < 0.5 && Math.abs(last[0] - pt[0]) < 0.5) || (Math.abs(prev[1] - last[1]) < 0.5 && Math.abs(last[1] - pt[1]) < 0.5))) {
      out[out.length - 1] = pt;
      continue;
    }
    out.push(pt);
  }
  if (out.length < 2) out.push(q);
  return out;
}

/** Zona útil para texto dentro de un contenedor (en escena, sin rotar). */
export function innerBox(el: El): { x: number; y: number; w: number; h: number } {
  const f = el.type === "ellipse" ? Math.SQRT1_2 : el.type === "diamond" ? 0.5 : 1;
  const w = el.width * f,
    h = el.height * f;
  return { x: el.x + (el.width - w) / 2, y: el.y + (el.height - h) / 2, w, h };
}

// ---------------------------------------------------------------- referencias

/**
 * Deja coherentes las referencias entre elementos: contenedores de texto,
 * vínculos de flechas y listas boundElements. Quita las que apuntan a
 * elementos inexistentes y agrega las que falten del otro lado.
 */
export function repairReferences(elements: El[]): void {
  const byId = new Map(elements.map((el) => [el.id, el]));
  const claimed = new Set<string>();
  for (const el of elements) {
    if (el.frameId && !byId.has(el.frameId)) el.frameId = null;
    if (el.type === "text" && el.containerId) {
      const container = byId.get(el.containerId);
      const ok =
        container &&
        (isShape(container) || container.type === "arrow") &&
        !claimed.has(container.id);
      if (ok) claimed.add(container.id);
      else el.containerId = null;
    }
    if (isLinear(el)) {
      for (const key of ["startBinding", "endBinding"] as const) {
        const b = el[key];
        if (!b) continue;
        const target = byId.get(b.elementId);
        if (el.type !== "arrow" || !target || !BINDABLE.has(target.type) || target.containerId) {
          el[key] = null;
        }
      }
    }
  }
  const refersTo = (source: El, targetId: string, type: string) =>
    type === "text"
      ? source.type === "text" && source.containerId === targetId
      : type === "arrow" &&
        isLinear(source) &&
        (source.startBinding?.elementId === targetId || source.endBinding?.elementId === targetId);
  const wanted = new Map<string, { id: string; type: string }[]>();
  for (const el of elements) {
    if (el.type === "text" && el.containerId) push(el.containerId, { id: el.id, type: "text" });
    if (isLinear(el)) {
      for (const b of [el.startBinding, el.endBinding]) {
        if (b) push(b.elementId, { id: el.id, type: "arrow" });
      }
    }
  }
  function push(target: string, ref: { id: string; type: string }) {
    const list = wanted.get(target) ?? [];
    if (!list.some((r) => r.id === ref.id)) list.push(ref);
    wanted.set(target, list);
  }
  for (const el of elements) {
    const kept = (el.boundElements ?? []).filter((ref, i, arr) => {
      const source = byId.get(ref.id);
      return (
        source && refersTo(source, el.id, ref.type) && arr.findIndex((r) => r.id === ref.id) === i
      );
    });
    for (const ref of wanted.get(el.id) ?? []) {
      if (!kept.some((r) => r.id === ref.id)) kept.push(ref);
    }
    if (kept.length) el.boundElements = kept;
    else if (el.boundElements) el.boundElements = null;
  }
}

/** Copia elementos con ids nuevos, conservando las relaciones internas. */
export function cloneWithNewIds(source: El[], dx: number, dy: number): El[] {
  const idMap = new Map<string, string>();
  const groupMap = new Map<string, string>();
  const clones = source.map((el) => {
    const c: El = structuredClone(el);
    c.id = randomId();
    idMap.set(el.id, c.id);
    c.x += dx;
    c.y += dy;
    c.seed = randomSeed();
    c.groupIds = el.groupIds.map((g) => {
      if (!groupMap.has(g)) groupMap.set(g, randomId());
      return groupMap.get(g)!;
    });
    delete c.index;
    bump(c);
    return c;
  });
  for (const c of clones) {
    if (c.containerId) c.containerId = idMap.get(c.containerId) ?? null;
    if (c.frameId && idMap.has(c.frameId)) c.frameId = idMap.get(c.frameId)!;
    for (const key of ["startBinding", "endBinding"] as const) {
      const b = c[key];
      if (b) c[key] = idMap.has(b.elementId) ? { ...b, elementId: idMap.get(b.elementId)! } : null;
    }
    if (c.boundElements) {
      c.boundElements = c.boundElements
        .filter((r) => idMap.has(r.id))
        .map((r) => ({ ...r, id: idMap.get(r.id)! }));
    }
  }
  return clones;
}

// ---------------------------------------------------------------- escena

export class Scene {
  elements: El[] = [];
  private byId = new Map<string, El>();

  setElements(elements: El[]): void {
    this.elements = elements;
    this.reindex();
  }

  reindex(): void {
    this.byId = new Map(this.elements.map((el) => [el.id, el]));
  }

  get(id: string | null | undefined): El | undefined {
    return id ? this.byId.get(id) : undefined;
  }

  add(el: El, afterId?: string): void {
    const i = afterId ? this.elements.findIndex((e) => e.id === afterId) : -1;
    if (i >= 0) this.elements.splice(i + 1, 0, el);
    else this.elements.push(el);
    this.byId.set(el.id, el);
  }

  boundText(el: El): El | undefined {
    const ref = el.boundElements?.find((r) => r.type === "text");
    return ref ? this.get(ref.id) : undefined;
  }

  /** Ids más los textos que contienen (para mover/borrar/copiar juntos). */
  withBoundText(ids: Iterable<string>): Set<string> {
    const out = new Set(ids);
    for (const id of [...out]) {
      const el = this.get(id);
      const t = el && this.boundText(el);
      if (t) out.add(t.id);
    }
    return out;
  }

  /** Ids más todo lo que se mueve con ellos: textos contenidos y el contenido de los frames. */
  withAttached(ids: Iterable<string>): Set<string> {
    const out = new Set(ids);
    const frames = [...out].filter((id) => {
      const el = this.get(id);
      return el && isFrame(el);
    });
    if (frames.length) {
      const set = new Set(frames);
      for (const el of this.elements) if (el.frameId && set.has(el.frameId)) out.add(el.id);
    }
    return this.withBoundText(out);
  }

  deleteIds(ids: Set<string>): void {
    const all = this.withBoundText(ids);
    this.elements = this.elements.filter((el) => !all.has(el.id));
    repairReferences(this.elements);
    this.reindex();
  }

  /** Vincula (o desvincula, con null) un extremo de una flecha a una forma. */
  bind(arrow: El, end: "start" | "end", shape: El | null, anchor: [number, number] | null = null): void {
    const key = end === "start" ? "startBinding" : "endBinding";
    const other = end === "start" ? "endBinding" : "startBinding";
    const old = arrow[key];
    if (old && old.elementId !== shape?.id && arrow[other]?.elementId !== old.elementId) {
      const prev = this.get(old.elementId);
      if (prev?.boundElements) {
        prev.boundElements = prev.boundElements.filter((r) => r.id !== arrow.id);
        if (!prev.boundElements.length) prev.boundElements = null;
        bump(prev);
      }
    }
    if (!shape) {
      arrow[key] = null;
      return;
    }
    const binding: Binding = { elementId: shape.id, focus: 0, gap: BINDING_GAP };
    if (anchor) Object.assign(binding, { fixedPoint: anchor, lmAnchored: true });
    arrow[key] = binding;
    if (!shape.boundElements?.some((r) => r.id === arrow.id)) {
      shape.boundElements = [...(shape.boundElements ?? []), { id: arrow.id, type: "arrow" }];
      bump(shape);
    }
  }

  /** Recalcula los extremos vinculados de una flecha (o todo el recorrido si es en codo). */
  updateArrow(arrow: El): void {
    if (arrow.elbowed) return this.routeElbow(arrow);
    const pts = absolutePoints(arrow);
    const n = pts.length;
    if (n < 2) return;
    const s = this.get(arrow.startBinding?.elementId);
    const e = this.get(arrow.endBinding?.elementId);
    if (!s && !e) return;
    const sGap = arrow.startBinding?.gap ?? BINDING_GAP,
      eGap = arrow.endBinding?.gap ?? BINDING_GAP;
    // Primero los extremos anclados por el usuario (quedan en el punto elegido)...
    const sAnchor = s && anchorOf(arrow.startBinding);
    const eAnchor = e && anchorOf(arrow.endBinding);
    if (s && sAnchor) pts[0] = anchorPoint(s, sAnchor, sGap);
    if (e && eAnchor) pts[n - 1] = anchorPoint(e, eAnchor, eGap);
    // ...después los automáticos, que apuntan hacia el otro extremo.
    if (s && !sAnchor) {
      const ref = n > 2 ? pts[1] : e ? (eAnchor ? pts[n - 1] : center(e)) : pts[n - 1];
      pts[0] = boundaryPoint(s, ref, sGap);
    }
    if (e && !eAnchor) {
      const ref = n > 2 ? pts[n - 2] : s ? (sAnchor ? pts[0] : center(s)) : pts[0];
      pts[n - 1] = boundaryPoint(e, ref, eGap);
    }
    setAbsolutePoints(arrow, trimEndKinks(pts));
    bump(arrow);
    this.layoutText(arrow);
  }

  /**
   * Flecha en codo: sale perpendicular del lado de la forma de origen que
   * mira al destino y entra perpendicular al lado del destino que mira al
   * origen, con tramos solo horizontales y verticales.
   */
  routeElbow(arrow: El): void {
    const pts = absolutePoints(arrow);
    if (pts.length < 2) return;
    const s = this.get(arrow.startBinding?.elementId);
    const e = this.get(arrow.endBinding?.elementId);
    const sGap = arrow.startBinding?.gap ?? BINDING_GAP,
      eGap = arrow.endBinding?.gap ?? BINDING_GAP;
    const p0 = pts[0],
      q0 = pts[pts.length - 1];
    const sc = s ? center(s) : p0,
      ec = e ? center(e) : q0;
    // Lados "naturales": los que se miran entre sí.
    const natS = s ? sideAttach(s, ec, sGap)[1] : axisToward(p0, q0);
    const natE = e ? sideAttach(e, sc, eGap)[1] : axisToward(q0, p0);
    // Se prueban las 4 formas (L o Z, horizontal o vertical) y gana la que no
    // atraviesa otras formas, con menos quiebres y más corta.
    const sx = Math.sign(ec[0] - sc[0]) || 1,
      sy = Math.sign(ec[1] - sc[1]) || 1;
    const startDirs: Point[] = [[sx, 0], [0, sy]];
    const endDirs: Point[] = [[-sx, 0], [0, -sy]];
    const obstacles = this.elements
      .filter((o) => o !== arrow && !isLinear(o) && o.type !== "freedraw" && !isFrame(o) && !(o.type === "text" && o.containerId))
      .map((o) => ({ id: o.id, box: sceneBounds(o) }));
    // Un extremo anclado sale siempre por el lado y el punto que eligió el usuario.
    const sAnchor = s && anchorOf(arrow.startBinding);
    const eAnchor = e && anchorOf(arrow.endBinding);
    const starts: [Point, Point][] = s && sAnchor ? [anchorOnSide(s, sAnchor, sGap)] : startDirs.map((hs) => [s ? attachOnSide(s, hs, sGap) : p0, hs]);
    const ends: [Point, Point][] = e && eAnchor ? [anchorOnSide(e, eAnchor, eGap)] : endDirs.map((he) => [e ? attachOnSide(e, he, eGap) : q0, he]);
    let best: { route: Point[]; p: Point; q: Point; score: number } | null = null;
    for (const [p, hs] of starts) {
      for (const [q, he] of ends) {
        const route = elbowRoute(p, hs, q, he);
        const natural = hs[0] === natS[0] && hs[1] === natS[1] && he[0] === natE[0] && he[1] === natE[1];
        const score = scoreRoute(route, hs, he, obstacles, s?.id, e?.id) - (natural ? 40 : 0);
        if (!best || score < best.score) best = { route, p, q, score };
      }
    }
    const { route, p, q } = best!;
    setAbsolutePoints(arrow, route);
    arrow.roundness = null;
    // Excalidraw guarda en las flechas en codo dónde se apoyan (proporción de la forma).
    for (const [key, shape, pt] of [["startBinding", s, p], ["endBinding", e, q]] as const) {
      const b = arrow[key];
      if (b && shape && !anchorOf(b)) b.fixedPoint = [(pt[0] - shape.x) / (shape.width || 1), (pt[1] - shape.y) / (shape.height || 1)];
    }
    bump(arrow);
    this.layoutText(arrow);
  }

  updateBoundArrows(el: El, skip?: Set<string>): void {
    for (const ref of el.boundElements ?? []) {
      if (ref.type !== "arrow" || skip?.has(ref.id)) continue;
      const arrow = this.get(ref.id);
      if (arrow) this.updateArrow(arrow);
    }
  }

  /** Coloca (y ajusta) el texto dentro de su contenedor. */
  layoutText(container: El): void {
    const t = this.boundText(container);
    if (!t) return;
    const fs = t.fontSize ?? 20,
      ff = t.fontFamily,
      lh = t.lineHeight ?? 1.25;
    const source = t.originalText ?? t.text ?? "";
    if (isLinear(container)) {
      const m = measureText(source, fs, ff, lh);
      const [mx, my] = linearMidpoint(container);
      Object.assign(t, { text: source, width: m.width, height: m.height, x: mx - m.width / 2, y: my - m.height / 2, angle: 0 });
      bump(t);
      return;
    }
    let inner = innerBox(container);
    const wrapped = wrapText(source, fs, ff, Math.max(1, inner.w - TEXT_PADDING * 2));
    const m = measureText(wrapped, fs, ff, lh);
    const needed = m.height + TEXT_PADDING * 2;
    if (needed > inner.h) {
      const ratio = inner.h > 0 ? container.height / inner.h : 1;
      container.height = needed * ratio;
      bump(container);
      inner = innerBox(container);
    }
    const align = t.textAlign ?? "center";
    const valign = t.verticalAlign ?? "middle";
    t.x =
      align === "left"
        ? inner.x + TEXT_PADDING
        : align === "right"
          ? inner.x + inner.w - TEXT_PADDING - m.width
          : inner.x + (inner.w - m.width) / 2;
    t.y =
      valign === "top"
        ? inner.y + TEXT_PADDING
        : valign === "bottom"
          ? inner.y + inner.h - TEXT_PADDING - m.height
          : inner.y + (inner.h - m.height) / 2;
    t.text = wrapped;
    t.width = m.width;
    t.height = m.height;
    t.angle = container.angle;
    bump(t);
  }

  /** Mide un texto suelto según su contenido. */
  measureFreeText(t: El): void {
    const source = t.originalText ?? t.text ?? "";
    const m = measureText(source, t.fontSize ?? 20, t.fontFamily, t.lineHeight ?? 1.25);
    t.text = source;
    t.width = m.width;
    t.height = m.height;
    bump(t);
  }

  /** Propaga el cambio de un elemento a su texto y a sus flechas. */
  afterChange(el: El, skipArrows?: Set<string>): void {
    if (el.type === "text") {
      const container = this.get(el.containerId);
      if (container) this.afterChange(container, skipArrows);
      else if (el.boundElements) this.updateBoundArrows(el, skipArrows);
      return;
    }
    this.layoutText(el);
    if (!isLinear(el)) this.updateBoundArrows(el, skipArrows);
  }

  /** Elemento seleccionable bajo el punto (el texto contenido elige su contenedor). */
  elementAt(p: Point, tol: number): El | undefined {
    for (let i = this.elements.length - 1; i >= 0; i--) {
      const el = this.elements[i];
      if (!hitTest(el, p, tol)) continue;
      if (el.type === "text" && el.containerId) return this.get(el.containerId) ?? el;
      return el;
    }
    return undefined;
  }

  bindableAt(p: Point, tol: number, exclude: Set<string>): El | undefined {
    for (let i = this.elements.length - 1; i >= 0; i--) {
      const el = this.elements[i];
      if (!BINDABLE.has(el.type) || el.containerId || exclude.has(el.id)) continue;
      if (hitTest(el, p, tol)) return el;
    }
    return undefined;
  }
}
