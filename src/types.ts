// Modelo de elementos de LM Diagram.
// Los campos siguen el formato público de archivos .excalidraw para que
// importar y exportar sea directo y sin pérdidas.

export type Point = [number, number];

export type ShapeType = "rectangle" | "diamond" | "ellipse";
export type EditableType = ShapeType | "arrow" | "line" | "freedraw" | "text";
/**
 * Además de los tipos editables, se aceptan los demás tipos de Excalidraw
 * (image, frame, embeddable…): se muestran, se mueven y se conservan.
 */
export type ElementType = EditableType | (string & {});

export const SUPPORTED_TYPES: ReadonlySet<string> = new Set<EditableType>([
  "rectangle",
  "diamond",
  "ellipse",
  "arrow",
  "line",
  "freedraw",
  "text",
]);

export interface Binding {
  elementId: string;
  focus?: number;
  gap?: number;
  [key: string]: unknown;
}

export interface BoundRef {
  id: string;
  type: string; // "arrow" | "text"
}

export interface El {
  id: string;
  type: ElementType;
  x: number;
  y: number;
  width: number;
  height: number;
  angle: number;
  strokeColor: string;
  backgroundColor: string;
  fillStyle: string;
  strokeWidth: number;
  strokeStyle: string;
  roughness: number;
  opacity: number;
  groupIds: string[];
  frameId: string | null;
  roundness: { type: number; value?: number } | null;
  seed: number;
  version: number;
  versionNonce: number;
  isDeleted: boolean;
  boundElements: BoundRef[] | null;
  updated: number;
  link: string | null;
  locked: boolean;
  index?: string;

  // Texto
  text?: string;
  originalText?: string;
  fontSize?: number;
  fontFamily?: number;
  textAlign?: string;
  verticalAlign?: string;
  containerId?: string | null;
  lineHeight?: number;
  autoResize?: boolean;

  // Líneas, flechas y trazo libre (puntos relativos a x, y)
  points?: Point[];
  lastCommittedPoint?: Point | null;
  startBinding?: Binding | null;
  endBinding?: Binding | null;
  startArrowhead?: string | null;
  endArrowhead?: string | null;
  /** Flecha en codo (tramos horizontales y verticales), como en Excalidraw. */
  elbowed?: boolean;
  pressures?: number[];
  simulatePressure?: boolean;

  // Imágenes y frames (tipos que se conservan sin editar su contenido)
  fileId?: string | null;
  scale?: [number, number];
  crop?: { x: number; y: number; width: number; height: number; naturalWidth: number; naturalHeight: number } | null;
  name?: string | null;
}

export interface SceneFile {
  type: "excalidraw";
  version: number;
  source: string;
  elements: El[];
  appState: Record<string, unknown>;
  files: Record<string, unknown>;
}
