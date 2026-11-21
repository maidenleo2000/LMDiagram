// Importación y exportación del formato público .excalidraw (JSON).
// Los campos desconocidos de cada elemento se conservan tal cual, así que un
// archivo importado y vuelto a guardar no pierde información de los
// elementos soportados.

import { SUPPORTED_TYPES, type Binding, type El, type Point, type SceneFile } from "./types";
import { randomSeed, repairReferences, updatePointsSize } from "./scene";

export interface ImportResult {
  elements: El[];
  viewBackgroundColor?: string;
  /** Archivos binarios (imágenes) del dibujo, tal cual vienen. */
  files: Record<string, unknown>;
  /** Elementos de tipos que LM Diagram muestra y conserva pero no edita (imágenes, frames…). */
  special: Record<string, number>;
  specialCount: number;
  /** Entradas descartadas por no ser elementos válidos (sin tipo). */
  ignored: Record<string, number>;
  ignoredCount: number;
}

export class ImportError extends Error {}

const num = (v: unknown, fallback: number) =>
  typeof v === "number" && Number.isFinite(v) ? v : fallback;
const str = (v: unknown, fallback: string) => (typeof v === "string" ? v : fallback);
const strOrNull = (v: unknown, fallback: string | null) =>
  typeof v === "string" ? v : v === null ? null : fallback;

function parsePoints(v: unknown, fallback: Point[]): Point[] {
  if (!Array.isArray(v)) return fallback;
  const pts: Point[] = [];
  for (const p of v) {
    if (Array.isArray(p) && p.length >= 2) pts.push([num(p[0], 0), num(p[1], 0)]);
  }
  return pts.length ? pts : fallback;
}

function parseBinding(v: unknown): Binding | null {
  if (!v || typeof v !== "object") return null;
  const b = v as Record<string, unknown>;
  if (typeof b.elementId !== "string") return null;
  return { ...b, elementId: b.elementId };
}

/**
 * Normaliza un elemento completando los campos comunes que falten. Los tipos
 * que LM Diagram no edita conservan todos sus campos propios.
 */
function restoreElement(raw: Record<string, unknown>): El {
  const type = raw.type as El["type"];
  const el = { ...raw } as unknown as El;
  el.id = typeof raw.id === "string" && raw.id ? raw.id : crypto.randomUUID();
  el.x = num(raw.x, 0);
  el.y = num(raw.y, 0);
  el.width = num(raw.width, 0);
  el.height = num(raw.height, 0);
  el.angle = num(raw.angle, 0);
  el.strokeColor = str(raw.strokeColor, "#1e1e1e");
  el.backgroundColor = str(raw.backgroundColor, "transparent");
  el.fillStyle = str(raw.fillStyle, "solid");
  el.strokeWidth = num(raw.strokeWidth, 2);
  el.strokeStyle = str(raw.strokeStyle, "solid");
  el.roughness = num(raw.roughness, 1);
  el.opacity = num(raw.opacity, 100);
  el.groupIds = Array.isArray(raw.groupIds) ? raw.groupIds.filter((g) => typeof g === "string") : [];
  el.frameId = strOrNull(raw.frameId, null);
  if (raw.roundness && typeof raw.roundness === "object") {
    const r = raw.roundness as Record<string, unknown>;
    el.roundness = { ...r, type: num(r.type, 3) };
  } else if (raw.roundness === undefined && raw.strokeSharpness === "round") {
    el.roundness = { type: type === "arrow" || type === "line" ? 2 : 3 };
  } else {
    el.roundness = null;
  }
  el.seed = num(raw.seed, randomSeed());
  el.version = num(raw.version, 1);
  el.versionNonce = num(raw.versionNonce, 0);
  el.isDeleted = false;
  el.boundElements = Array.isArray(raw.boundElements)
    ? raw.boundElements
        .filter((r) => r && typeof r === "object" && typeof r.id === "string")
        .map((r) => ({ ...r, id: r.id, type: str(r.type, "arrow") }))
    : null;
  el.updated = num(raw.updated, Date.now());
  el.link = strOrNull(raw.link, null);
  el.locked = raw.locked === true;

  if (type === "text") {
    el.text = str(raw.text, "");
    el.originalText = str(raw.originalText, el.text);
    el.fontSize = num(raw.fontSize, 20);
    el.fontFamily = num(raw.fontFamily, 1);
    el.textAlign = str(raw.textAlign, "left");
    el.verticalAlign = str(raw.verticalAlign, "top");
    el.containerId = strOrNull(raw.containerId, null);
    el.lineHeight = num(raw.lineHeight, 1.25);
    el.autoResize = raw.autoResize !== false;
  }
  if (type === "arrow" || type === "line") {
    el.points = parsePoints(raw.points, [
      [0, 0],
      [el.width, el.height],
    ]);
    el.lastCommittedPoint = null;
    el.startBinding = type === "arrow" ? parseBinding(raw.startBinding) : null;
    el.endBinding = type === "arrow" ? parseBinding(raw.endBinding) : null;
    el.startArrowhead = strOrNull(raw.startArrowhead, null);
    el.endArrowhead = strOrNull(raw.endArrowhead, type === "arrow" ? "arrow" : null);
    updatePointsSize(el);
  }
  if (type === "freedraw") {
    el.points = parsePoints(raw.points, [[0, 0]]);
    el.pressures = Array.isArray(raw.pressures) ? raw.pressures.map((p) => num(p, 0.5)) : [];
    el.simulatePressure = raw.simulatePressure !== false;
    el.lastCommittedPoint = null;
  }
  return el;
}

/** Interpreta el texto de un archivo .excalidraw (o portapapeles de Excalidraw). */
export function parseExcalidraw(text: string): ImportResult {
  let data: unknown;
  try {
    data = JSON.parse(text);
  } catch {
    throw new ImportError("El archivo no es JSON válido.");
  }
  if (!data || typeof data !== "object") throw new ImportError("El archivo está vacío o no es válido.");
  const d = data as Record<string, unknown>;
  if (d.type !== "excalidraw" && d.type !== "excalidraw/clipboard") {
    throw new ImportError('No es un archivo de Excalidraw (falta type: "excalidraw").');
  }
  if (!Array.isArray(d.elements)) throw new ImportError("El archivo no tiene una lista de elementos.");

  const elements: El[] = [];
  const ignored: Record<string, number> = {};
  const special: Record<string, number> = {};
  let ignoredCount = 0;
  let specialCount = 0;
  const seen = new Set<string>();
  for (const raw of d.elements) {
    if (!raw || typeof raw !== "object") continue;
    const r = raw as Record<string, unknown>;
    if (r.isDeleted === true) continue; // borrados: no son contenido visible
    if (typeof r.type !== "string" || !r.type) {
      ignored["sin tipo"] = (ignored["sin tipo"] ?? 0) + 1;
      ignoredCount++;
      continue;
    }
    if (!SUPPORTED_TYPES.has(r.type)) {
      special[r.type] = (special[r.type] ?? 0) + 1;
      specialCount++;
    }
    const el = restoreElement(r);
    if (seen.has(el.id)) continue;
    seen.add(el.id);
    elements.push(el);
  }
  repairReferences(elements);
  const appState = (d.appState && typeof d.appState === "object" ? d.appState : {}) as Record<string, unknown>;
  const files =
    d.files && typeof d.files === "object" && !Array.isArray(d.files) ? { ...(d.files as Record<string, unknown>) } : {};
  return {
    elements,
    viewBackgroundColor: typeof appState.viewBackgroundColor === "string" ? appState.viewBackgroundColor : undefined,
    files,
    special,
    specialCount,
    ignored,
    ignoredCount,
  };
}

/** Describe un conteo por tipo, p. ej. "2 image, 1 frame". */
export function describeCounts(counts: Record<string, number>): string {
  return Object.entries(counts)
    .map(([type, n]) => `${n} ${type}`)
    .join(", ");
}

/**
 * Genera el JSON de un archivo .excalidraw. Se omite `index` (orden
 * fraccional): el orden del arreglo es el que manda y Excalidraw lo
 * regenera al abrir.
 */
export function serializeExcalidraw(
  elements: El[],
  viewBackgroundColor: string,
  allFiles: Record<string, unknown> = {},
): SceneFile {
  // Solo los archivos que usan las imágenes del dibujo.
  const files: Record<string, unknown> = {};
  for (const el of elements) {
    const id = el.fileId;
    if (typeof id === "string" && id in allFiles) files[id] = allFiles[id];
  }
  return {
    type: "excalidraw",
    version: 2,
    source: "lm-diagram",
    elements: elements.map((el) => {
      const copy = structuredClone(el);
      delete copy.index;
      return copy;
    }),
    appState: { gridSize: 20, gridStep: 5, gridModeEnabled: false, viewBackgroundColor },
    files,
  };
}
