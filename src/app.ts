import type { El, ElementType, Point } from "./types";
import {
  DEFAULT_STYLE,
  Scene,
  absolutePoints,
  boundsOf,
  bump,
  cloneWithNewIds,
  hasPoints,
  innerBox,
  isLinear,
  isShape,
  isEditable,
  anchorFor,
  anchorPoint,
  anchorOnSide,
  BINDING_GAP,
  arrowTypeOf,
  localBounds,
  newElement,
  randomId,
  repairReferences,
  sceneBounds,
  segmentMidpoints,
  setAbsolutePoints,
  updatePointsSize,
  TEXT_PADDING,
  type Style,
} from "./scene";
import { ImportError, describeCounts, parseExcalidraw, serializeExcalidraw, type ImportResult } from "./excalidraw";
import { DriveUi, type DriveDoc, type DriveHost } from "./drive-ui";
import { LibraryUi, type LibraryHost, type LocalDoc } from "./library-ui";
import { CloudUi, type CloudDoc, type CloudHost, type DocSource } from "./cloud-ui";
import { createCloudBackend } from "./cloud";
import { toDrawio } from "./drawio";
import { arrowLabelIds, drawElement, exportPng, exportSvg, registerFiles, setImageLoadHandler } from "./render";
import { fontStack } from "./text";

type Tool = "hand" | "selection" | "rectangle" | "diamond" | "ellipse" | "arrow" | "line" | "freedraw" | "text" | "eraser";
type Handle = "nw" | "n" | "ne" | "e" | "se" | "s" | "sw" | "w";

type Drag =
  | { kind: "pan"; sx: number; sy: number; scrollX: number; scrollY: number }
  | { kind: "create"; el: El; origin: Point }
  | { kind: "linear"; el: El; origin: Point }
  | { kind: "freedraw"; el: El }
  | { kind: "move"; origin: Point; ids: Set<string>; orig: Map<string, Point>; moved: boolean }
  | { kind: "resize"; el: El; handle: Handle; orig: { x: number; y: number; w: number; h: number; fontSize: number; abs: Point[] } }
  | { kind: "point"; el: El; index: number }
  | { kind: "midpoint"; el: El; segment: number; origin: Point }
  | { kind: "box"; origin: Point; current: Point; base: Set<string> }
  | { kind: "erase"; changed: boolean };

const STORAGE_KEY = "lm-diagram:escena";
const STYLE_KEY = "lm-diagram:estilo";
const HISTORY_LIMIT = 200;

const STROKE_COLORS = ["#1e1e1e", "#d32f2f", "#388e3c", "#1976d2", "#f57c00", "#7b1fa2"];
const BG_COLORS = ["transparent", "#ffcdd2", "#c8e6c9", "#bbdefb", "#ffe0b2", "#e1bee7"];
const ARROWHEADS: [string, string][] = [
  ["", "Sin punta"],
  ["arrow", "Flecha"],
  ["triangle", "Triángulo"],
  ["dot", "Punto"],
  ["bar", "Barra"],
  ["diamond", "Rombo"],
];

const TOOL_KEYS: Record<string, Tool> = {
  v: "selection", "1": "selection", h: "hand",
  r: "rectangle", "2": "rectangle", d: "diamond", "3": "diamond", o: "ellipse", "4": "ellipse",
  a: "arrow", "5": "arrow", l: "line", "6": "line", p: "freedraw", "7": "freedraw",
  t: "text", "8": "text", e: "eraser", "0": "eraser",
};

const HINTS: Partial<Record<Tool, string>> = {
  arrow: "Arrastra de una forma a otra, o haz clic y sigue haciendo clic para agregar puntos; termina con clic en una forma, doble clic o Esc.",
  line: "Arrastra para dibujar una línea, o clic a clic para varios puntos (termina con doble clic o Esc). Mayús: 15°.",
  freedraw: "Dibuja libremente. Esc para volver a seleccionar.",
  text: "Haz clic para escribir. Sobre una forma, el texto queda dentro.",
  eraser: "Haz clic o arrastra sobre los elementos para borrarlos.",
  hand: "Arrastra para mover el lienzo.",
  rectangle: "Arrastra para dibujar. Mayús: cuadrado.",
  diamond: "Arrastra para dibujar. Mayús: proporciones fijas.",
  ellipse: "Arrastra para dibujar. Mayús: círculo.",
};

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

export class App implements DriveHost, LibraryHost, CloudHost {
  scene = new Scene();
  selected = new Set<string>();
  tool: Tool = "selection";
  style: Style = { ...DEFAULT_STYLE };
  zoom = 1;
  scrollX = 0;
  scrollY = 0;
  background = "#ffffff";
  fileName = "";
  fileHandle: any = null;
  driveFile: DriveDoc | null = null;
  /** Dibujo abierto desde la carpeta local de la biblioteca. */
  localFile: LocalDoc | null = null;
  library!: LibraryUi;
  /** Diagrama abierto desde "Mi cuenta" (nube). */
  cloudFile: CloudDoc | null = null;
  cloud!: CloudUi;
  /** Imágenes del dibujo (sección "files" del formato .excalidraw). */
  files: Record<string, unknown> = {};
  drive!: DriveUi;

  private canvas = $<HTMLCanvasElement>("#canvas");
  private ctx = this.canvas.getContext("2d")!;
  private editor = $<HTMLTextAreaElement>("#text-editor");
  private dpr = window.devicePixelRatio || 1;
  private drag: Drag | null = null;
  private editing: { id: string } | null = null;
  private bindTarget: El | null = null;
  private spaceDown = false;
  private lastPointer: Point = [0, 0];
  private history: string[] = [];
  private historyIndex = -1;
  private renderQueued = false;
  private saveTimer = 0;
  private toastTimer = 0;
  /** Se está saliendo de la página para migrar: no guardar el lienzo vacío. */
  private leaving = false;
  private storageWarned = false;
  /** Flecha o línea que se está dibujando clic a clic (sigue al mouse). */
  private multi: { el: El } | null = null;
  private multiEndedAt = 0;
  /** Último uso del botón del medio (para que no pegue nada). */
  private middleAt = -Infinity;

  start(): void {
    setImageLoadHandler(() => this.requestRender());
    this.loadStyle();
    this.buildPanel();
    this.bindUi();
    this.resize();
    this.restoreAutosave();
    this.history = [this.snapshot()];
    this.historyIndex = 0;
    this.setTool("selection");
    this.drive = new DriveUi(this);
    this.drive.init();
    this.library = new LibraryUi(this);
    this.cloud = new CloudUi(this, createCloudBackend());
    this.library.setCloud(this.cloud);
    void this.library.init();
    void this.cloud.init();
    this.updateTitle();
    this.requestRender();
    void this.migrateFromLoopbackIp();
  }

  /**
   * La app pasó de http://127.0.0.1:5178 a http://localhost:5178 (Google solo
   * acepta "localhost"). El guardado automático depende de la dirección, así
   * que la primera vez se trae el de la dirección anterior: se visita una vez
   * 127.0.0.1/migrar.html, que lo deja en el servidor local y vuelve aquí.
   */
  private async migrateFromLoopbackIp(): Promise<void> {
    const MIGRATED = "lm-diagram:migrado";
    try {
      if (location.hostname !== "localhost" || localStorage.getItem(MIGRATED)) return;
      if (localStorage.getItem(STORAGE_KEY) || this.historyIndex > 0) {
        localStorage.setItem(MIGRATED, "1");
        return;
      }
      if (new URLSearchParams(location.search).has("migrado")) {
        localStorage.setItem(MIGRATED, "1");
        history.replaceState(null, "", location.pathname);
        const res = await fetch("/__migracion", { cache: "no-store" });
        if (res.status !== 200) return;
        const data = (await res.json()) as Record<string, string>;
        if (this.historyIndex > 0 || localStorage.getItem(STORAGE_KEY)) return; // ya se empezó a dibujar
        for (const [k, v] of Object.entries(data)) {
          if (k.startsWith("lm-diagram:") && k !== MIGRATED && typeof v === "string") localStorage.setItem(k, v);
        }
        if (!data[STORAGE_KEY]) return;
        this.loadStyle();
        this.restoreAutosave();
        this.history = [this.snapshot()];
        this.historyIndex = 0;
        this.updateTitle();
        this.updatePanel();
        this.requestRender();
        this.toast("Se recuperó el dibujo guardado en la dirección anterior de la app.");
        return;
      }
      // Solo con el servidor de LM Diagram, que atiende las dos direcciones.
      const health = await fetch("/__lm-diagram", { cache: "no-store" }).then((r) => r.text(), () => "");
      if (health !== "lm-diagram" || this.historyIndex > 0) return;
      this.leaving = true;
      location.replace(`http://127.0.0.1:${location.port}/migrar.html`);
    } catch {
      /* sin migración */
    }
  }

  // ------------------------------------------------------------ coordenadas

  private toScene(clientX: number, clientY: number): Point {
    return [clientX / this.zoom - this.scrollX, clientY / this.zoom - this.scrollY];
  }

  private toScreen([x, y]: Point): Point {
    return [(x + this.scrollX) * this.zoom, (y + this.scrollY) * this.zoom];
  }

  private get tol(): number {
    return 6 / this.zoom;
  }

  // ------------------------------------------------------------ historial

  private snapshot(): string {
    return JSON.stringify(this.scene.elements);
  }

  /** Registra el estado actual en el historial si cambió. */
  commit(): void {
    const snap = this.snapshot();
    if (snap === this.history[this.historyIndex]) return;
    this.history = this.history.slice(0, this.historyIndex + 1);
    this.history.push(snap);
    if (this.history.length > HISTORY_LIMIT) this.history.shift();
    this.historyIndex = this.history.length - 1;
    this.scheduleSave();
    this.updatePanel();
    this.drive?.onChange();
    this.library?.onChange();
    this.cloud?.onChange();
  }

  private restore(snap: string): void {
    this.scene.setElements(JSON.parse(snap));
    for (const id of [...this.selected]) if (!this.scene.get(id)) this.selected.delete(id);
    this.scheduleSave();
    this.drive?.onChange();
    this.library?.onChange();
    this.cloud?.onChange();
    this.updatePanel();
    this.requestRender();
  }

  undo(): void {
    if (this.editing) this.finishEditing();
    if (this.historyIndex <= 0) return;
    this.historyIndex--;
    this.restore(this.history[this.historyIndex]);
  }

  redo(): void {
    if (this.historyIndex >= this.history.length - 1) return;
    this.historyIndex++;
    this.restore(this.history[this.historyIndex]);
  }

  // ------------------------------------------------------------ guardado local

  private scheduleSave(): void {
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => this.saveLocal(), 300);
  }

  private saveLocal(): void {
    if (this.leaving) return;
    try {
      const data = {
        scene: serializeExcalidraw(this.scene.elements, this.background, this.files),
        view: { zoom: this.zoom, scrollX: this.scrollX, scrollY: this.scrollY },
        fileName: this.fileName,
        driveFile: this.driveFile,
        localFile: this.localFile,
        cloudFile: this.cloudFile,
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
      this.storageWarned = false;
    } catch {
      // Lleno (p. ej. muchas imágenes): avisar una vez, el resto sigue funcionando.
      if (!this.storageWarned) {
        this.storageWarned = true;
        this.toast("El dibujo es demasiado grande para el guardado automático del navegador. Guárdalo en un archivo o en Drive.", true);
      }
    }
  }

  private restoreAutosave(): void {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return;
      const data = JSON.parse(raw);
      const result = parseExcalidraw(JSON.stringify(data.scene));
      this.scene.setElements(result.elements);
      this.files = result.files;
      registerFiles(this.files);
      if (result.viewBackgroundColor) this.setBackground(result.viewBackgroundColor);
      if (data.view) {
        this.zoom = Number(data.view.zoom) || 1;
        this.scrollX = Number(data.view.scrollX) || 0;
        this.scrollY = Number(data.view.scrollY) || 0;
      }
      this.fileName = typeof data.fileName === "string" ? data.fileName : "";
      const c = data.cloudFile;
      this.cloudFile =
        c && typeof c.id === "string" && typeof c.name === "string" && typeof c.version === "number"
          ? { id: c.id, name: c.name, version: c.version, pending: c.pending === true }
          : null;
      const l = data.localFile;
      this.localFile =
        l && typeof l.path === "string" && typeof l.name === "string"
          ? { path: l.path, name: l.name, pending: l.pending === true }
          : null;
      const d = data.driveFile;
      this.driveFile =
        d && typeof d.id === "string" && typeof d.name === "string"
          ? { id: d.id, name: d.name, readOnly: d.readOnly === true, pending: d.pending === true }
          : null;
    } catch {
      /* guardado dañado: se empieza vacío */
    }
  }

  private loadStyle(): void {
    try {
      const raw = localStorage.getItem(STYLE_KEY);
      if (raw) this.style = { ...DEFAULT_STYLE, ...JSON.parse(raw) };
    } catch {
      /* sin estilo guardado */
    }
  }

  private saveStyle(): void {
    try {
      localStorage.setItem(STYLE_KEY, JSON.stringify(this.style));
    } catch {
      /* ignorado */
    }
  }

  // ------------------------------------------------------------ render

  requestRender(): void {
    if (this.renderQueued) return;
    this.renderQueued = true;
    requestAnimationFrame(() => {
      this.renderQueued = false;
      this.render();
    });
  }

  private resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    this.canvas.width = Math.floor(window.innerWidth * this.dpr);
    this.canvas.height = Math.floor(window.innerHeight * this.dpr);
    this.canvas.style.width = `${window.innerWidth}px`;
    this.canvas.style.height = `${window.innerHeight}px`;
    this.requestRender();
  }

  private render(): void {
    const ctx = this.ctx;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.fillStyle = this.background;
    ctx.fillRect(0, 0, window.innerWidth, window.innerHeight);
    ctx.save();
    ctx.scale(this.zoom, this.zoom);
    ctx.translate(this.scrollX, this.scrollY);
    const [vx1, vy1] = this.toScene(0, 0);
    const [vx2, vy2] = this.toScene(window.innerWidth, window.innerHeight);
    const labels = arrowLabelIds(this.scene.elements);
    for (const el of this.scene.elements) {
      if (this.editing?.id === el.id) continue;
      const b = sceneBounds(el);
      const m = el.strokeWidth * 4 + 30;
      if (b.maxX + m < vx1 || b.minX - m > vx2 || b.maxY + m < vy1 || b.minY - m > vy2) continue;
      drawElement(ctx, el, labels.has(el.id) ? this.background : undefined);
    }
    this.renderOverlay(ctx);
    ctx.restore();
    this.updateZoomLabel();
  }

  private renderOverlay(ctx: CanvasRenderingContext2D): void {
    const z = this.zoom;
    ctx.lineWidth = 1 / z;
    if (this.bindTarget) {
      // Vista previa de dónde se conecta la flecha: un punto si se ancla en el
      // borde, o toda la forma resaltada si se acomoda sola (zona central).
      const t = this.bindTarget;
      const anchor = anchorFor(t, this.lastPointer);
      ctx.save();
      ctx.strokeStyle = anchor ? "rgba(91, 75, 214, 0.22)" : "rgba(91, 75, 214, 0.45)";
      ctx.lineWidth = 6 / z;
      this.traceOutline(ctx, t, 6 / z);
      if (anchor) {
        const active = this.drag && "el" in this.drag ? this.drag.el : this.multi?.el;
        const elbow = active ? !!active.elbowed : this.tool === "arrow" && this.style.arrowType === "elbow";
        const [x, y] = elbow ? anchorOnSide(t, anchor, BINDING_GAP)[0] : anchorPoint(t, anchor, BINDING_GAP);
        ctx.fillStyle = "#5b4bd6";
        ctx.strokeStyle = "#ffffff";
        ctx.lineWidth = 2 / z;
        ctx.beginPath();
        ctx.arc(x, y, 6 / z, 0, Math.PI * 2);
        ctx.fill();
        ctx.stroke();
      }
      ctx.restore();
    }
    const sel = this.selectedElements();
    ctx.strokeStyle = "#5b4bd6";
    ctx.setLineDash([4 / z, 3 / z]);
    for (const el of sel) {
      if (hasPoints(el) && el.type !== "freedraw" && sel.length === 1) continue;
      this.withElementTransform(ctx, el, () => {
        const b = localBounds(el);
        const p = 4 / z;
        ctx.strokeRect(b.minX - p, b.minY - p, b.maxX - b.minX + 2 * p, b.maxY - b.minY + 2 * p);
      });
    }
    if (sel.length > 1) {
      const b = boundsOf(sel)!;
      const p = 8 / z;
      ctx.strokeRect(b.minX - p, b.minY - p, b.maxX - b.minX + 2 * p, b.maxY - b.minY + 2 * p);
    }
    ctx.setLineDash([]);
    if (sel.length === 1 && !this.drag?.kind.match(/move|create/)) {
      const el = sel[0];
      ctx.fillStyle = "#ffffff";
      if (isLinear(el)) {
        for (const p of this.handlePoints(el)) {
          ctx.beginPath();
          ctx.arc(p[0], p[1], 5 / z, 0, Math.PI * 2);
          ctx.fill();
          ctx.stroke();
        }
        // Asas de punto medio: arrastrarlas curva la flecha o la línea.
        if (!this.drag && !el.elbowed) {
          ctx.save();
          ctx.fillStyle = "rgba(91, 75, 214, 0.35)";
          ctx.strokeStyle = "rgba(91, 75, 214, 0.6)";
          for (const p of segmentMidpoints(el)) {
            ctx.beginPath();
            ctx.arc(p[0], p[1], 4 / z, 0, Math.PI * 2);
            ctx.fill();
            ctx.stroke();
          }
          ctx.restore();
        }
      } else if (el.angle === 0) {
        for (const [, [hx, hy]] of this.handles(el)) {
          const s = 8 / z;
          ctx.fillRect(hx - s / 2, hy - s / 2, s, s);
          ctx.strokeRect(hx - s / 2, hy - s / 2, s, s);
        }
      }
    }
    if (this.drag?.kind === "box") {
      const [x1, y1] = this.drag.origin;
      const [x2, y2] = this.drag.current;
      ctx.fillStyle = "rgba(91, 75, 214, 0.08)";
      ctx.fillRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
      ctx.strokeRect(Math.min(x1, x2), Math.min(y1, y2), Math.abs(x2 - x1), Math.abs(y2 - y1));
    }
  }

  private withElementTransform(ctx: CanvasRenderingContext2D, el: El, fn: () => void): void {
    const b = localBounds(el);
    const cx = (b.minX + b.maxX) / 2,
      cy = (b.minY + b.maxY) / 2;
    ctx.save();
    ctx.translate(el.x + cx, el.y + cy);
    ctx.rotate(el.angle);
    ctx.translate(-cx, -cy);
    fn();
    ctx.restore();
  }

  private traceOutline(ctx: CanvasRenderingContext2D, el: El, pad: number): void {
    this.withElementTransform(ctx, el, () => {
      const w = el.width,
        h = el.height;
      ctx.beginPath();
      if (el.type === "ellipse") ctx.ellipse(w / 2, h / 2, w / 2 + pad, h / 2 + pad, 0, 0, Math.PI * 2);
      else if (el.type === "diamond") {
        ctx.moveTo(w / 2, -pad);
        ctx.lineTo(w + pad, h / 2);
        ctx.lineTo(w / 2, h + pad);
        ctx.lineTo(-pad, h / 2);
        ctx.closePath();
      } else ctx.rect(-pad, -pad, w + 2 * pad, h + 2 * pad);
      ctx.stroke();
    });
  }

  private handles(el: El): [Handle, Point][] {
    const p = 4 / this.zoom;
    const x1 = el.x - p,
      y1 = el.y - p,
      x2 = el.x + el.width + p,
      y2 = el.y + el.height + p;
    const mx = (x1 + x2) / 2,
      my = (y1 + y2) / 2;
    const corners: [Handle, Point][] = [
      ["nw", [x1, y1]], ["ne", [x2, y1]], ["se", [x2, y2]], ["sw", [x1, y2]],
    ];
    if (el.type === "text") return corners;
    const small = el.width * this.zoom < 30 || el.height * this.zoom < 30;
    if (small) return corners;
    return [...corners, ["n", [mx, y1]], ["e", [x2, my]], ["s", [mx, y2]], ["w", [x1, my]]];
  }

  // ------------------------------------------------------------ selección

  selectedElements(): El[] {
    return this.scene.elements.filter((el) => this.selected.has(el.id));
  }

  private setSelection(ids: Iterable<string>): void {
    this.selected = new Set(ids);
    this.updatePanel();
    this.requestRender();
  }

  /** Al elegir un elemento agrupado se elige todo su grupo exterior. */
  private expandGroup(el: El): string[] {
    const outer = el.groupIds[el.groupIds.length - 1];
    if (!outer) return [el.id];
    return this.scene.elements.filter((e) => e.groupIds.includes(outer)).map((e) => e.id);
  }

  // ------------------------------------------------------------ herramientas

  setTool(tool: Tool): void {
    if (this.editing) this.finishEditing();
    if (this.multi) this.finishMulti(true);
    this.tool = tool;
    if (tool !== "selection") this.setSelection([]);
    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) =>
      b.classList.toggle("active", b.dataset.tool === tool),
    );
    $("#hint").textContent = HINTS[tool] ?? "";
    this.updateCursor();
    this.updatePanel();
  }

  private updateCursor(hover?: string): void {
    const t = this.tool;
    this.canvas.style.cursor =
      hover ??
      (t === "hand" || this.spaceDown ? "grab" : t === "selection" ? "default" : t === "text" ? "text" : t === "eraser" ? "cell" : "crosshair");
  }

  // ------------------------------------------------------------ puntero

  private onPointerDown(e: PointerEvent): void {
    if (this.editing) this.finishEditing();
    $("#menu").hidden = true;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* puntero sintético o ya liberado */
    }
    const p = this.toScene(e.clientX, e.clientY);
    this.lastPointer = p;
    if (e.button === 1 || this.spaceDown || this.tool === "hand") {
      if (e.button === 1) {
        // Botón del medio: solo mueve el lienzo (sin autodesplazamiento ni pegado).
        e.preventDefault();
        this.middleAt = performance.now();
      }
      this.drag = { kind: "pan", sx: e.clientX, sy: e.clientY, scrollX: this.scrollX, scrollY: this.scrollY };
      this.canvas.style.cursor = "grabbing";
      return;
    }
    if (e.button !== 0) return;
    if (this.multi) {
      this.multiClick(p, e.shiftKey);
      this.requestRender();
      return;
    }
    switch (this.tool) {
      case "selection":
        this.pointerDownSelection(p, e);
        break;
      case "rectangle":
      case "diamond":
      case "ellipse": {
        const el = newElement(this.tool, p[0], p[1], this.style);
        this.scene.add(el);
        this.drag = { kind: "create", el, origin: p };
        break;
      }
      case "arrow":
      case "line": {
        const el = newElement(this.tool, p[0], p[1], this.style);
        this.scene.add(el);
        if (el.type === "arrow") {
          const target = this.scene.bindableAt(p, this.tol, new Set());
          if (target) this.scene.bind(el, "start", target, anchorFor(target, p));
        }
        this.drag = { kind: "linear", el, origin: p };
        break;
      }
      case "freedraw": {
        const el = newElement("freedraw", p[0], p[1], this.style);
        this.scene.add(el);
        this.drag = { kind: "freedraw", el };
        break;
      }
      case "text": {
        e.preventDefault();
        const hit = this.scene.elementAt(p, this.tol);
        if (hit && (isShape(hit) || hit.type === "arrow")) this.editContainerText(hit);
        else if (hit?.type === "text") this.startEditing(hit);
        else this.createTextAt(p);
        break;
      }
      case "eraser":
        this.drag = { kind: "erase", changed: false };
        this.eraseAt(p);
        break;
      default:
        break;
    }
    this.requestRender();
  }

  private pointerDownSelection(p: Point, e: PointerEvent): void {
    const sel = this.selectedElements();
    if (sel.length === 1) {
      const el = sel[0];
      if (isLinear(el)) {
        const pts = absolutePoints(el);
        const index = pts.findIndex(
          (q, i) => (!el.elbowed || i === 0 || i === pts.length - 1) && Math.hypot(q[0] - p[0], q[1] - p[1]) <= this.tol * 1.3,
        );
        if (index >= 0) {
          if (el.type === "arrow" && (index === 0 || index === pts.length - 1)) {
            this.scene.bind(el, index === 0 ? "start" : "end", null);
          }
          this.drag = { kind: "point", el, index };
          return;
        }
        const segment = this.midpointAt(el, p);
        if (segment >= 0) {
          this.drag = { kind: "midpoint", el, segment, origin: p };
          return;
        }
      } else if (el.angle === 0) {
        const handle = this.handles(el).find(([, [hx, hy]]) => Math.abs(hx - p[0]) <= this.tol && Math.abs(hy - p[1]) <= this.tol);
        if (handle) {
          this.drag = {
            kind: "resize",
            el,
            handle: handle[0],
            orig: { x: el.x, y: el.y, w: el.width, h: el.height, fontSize: el.fontSize ?? 20, abs: hasPoints(el) ? absolutePoints(el) : [] },
          };
          return;
        }
      }
    }
    const hit = this.scene.elementAt(p, this.tol);
    if (hit) {
      const ids = this.expandGroup(hit);
      if (e.shiftKey) {
        if (this.selected.has(hit.id)) {
          ids.forEach((id) => this.selected.delete(id));
          this.setSelection(this.selected);
          return;
        }
        this.setSelection([...this.selected, ...ids]);
      } else if (!this.selected.has(hit.id)) {
        this.setSelection(ids);
      }
      const moving = this.scene.withAttached(this.selected);
      const orig = new Map<string, Point>();
      for (const id of moving) {
        const el = this.scene.get(id)!;
        orig.set(id, [el.x, el.y]);
      }
      this.drag = { kind: "move", origin: p, ids: moving, orig, moved: false };
    } else {
      if (!e.shiftKey) this.setSelection([]);
      this.drag = { kind: "box", origin: p, current: p, base: new Set(this.selected) };
    }
  }

  private onPointerMove(e: PointerEvent): void {
    const p = this.toScene(e.clientX, e.clientY);
    this.lastPointer = p;
    const d = this.drag;
    if (!d) {
      if (this.multi) this.multiMove(p, e.shiftKey);
      else this.hover(p);
      return;
    }
    switch (d.kind) {
      case "pan":
        this.scrollX = d.scrollX + (e.clientX - d.sx) / this.zoom;
        this.scrollY = d.scrollY + (e.clientY - d.sy) / this.zoom;
        break;
      case "create": {
        let [x2, y2] = p;
        const [x1, y1] = d.origin;
        if (e.shiftKey) {
          const s = Math.max(Math.abs(x2 - x1), Math.abs(y2 - y1));
          x2 = x1 + Math.sign(x2 - x1 || 1) * s;
          y2 = y1 + Math.sign(y2 - y1 || 1) * s;
        }
        Object.assign(d.el, { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
        bump(d.el);
        break;
      }
      case "linear": {
        const end = e.shiftKey ? snapAngle(d.origin, p) : p;
        setAbsolutePoints(d.el, [d.origin, end]);
        if (d.el.type === "arrow") {
          const exclude = new Set([d.el.id]);
          this.bindTarget = this.scene.bindableAt(end, this.tol, exclude) ?? null;
          this.scene.updateArrow(d.el);
        }
        bump(d.el);
        break;
      }
      case "freedraw": {
        const el = d.el;
        el.points!.push([p[0] - el.x, p[1] - el.y]);
        updatePointsSize(el);
        bump(el);
        break;
      }
      case "move":
        this.dragMove(d, p);
        break;
      case "resize":
        this.dragResize(d, p, e.shiftKey);
        break;
      case "point": {
        const pts = absolutePoints(d.el);
        const last = d.index === pts.length - 1;
        const anchor = d.index === 0 ? pts[1] : last ? pts[pts.length - 2] : null;
        pts[d.index] = e.shiftKey && anchor ? snapAngle(anchor, p) : p;
        setAbsolutePoints(d.el, pts);
        if (d.el.type === "arrow" && (d.index === 0 || last)) {
          this.bindTarget = this.scene.bindableAt(pts[d.index], this.tol, new Set([d.el.id])) ?? null;
        }
        // Los extremos vinculados se reorientan hacia el punto movido.
        if (d.el.type === "arrow") this.scene.updateArrow(d.el);
        bump(d.el);
        break;
      }
      case "midpoint": {
        // Al empezar a arrastrar se inserta un punto nuevo en ese tramo.
        if (Math.hypot(p[0] - d.origin[0], p[1] - d.origin[1]) * this.zoom < 3) break;
        const pts = absolutePoints(d.el);
        pts.splice(d.segment + 1, 0, p);
        setAbsolutePoints(d.el, pts);
        if (d.el.type === "arrow") this.scene.updateArrow(d.el);
        bump(d.el);
        this.drag = { kind: "point", el: d.el, index: d.segment + 1 };
        break;
      }
      case "box": {
        d.current = p;
        const x1 = Math.min(d.origin[0], p[0]),
          x2 = Math.max(d.origin[0], p[0]);
        const y1 = Math.min(d.origin[1], p[1]),
          y2 = Math.max(d.origin[1], p[1]);
        const ids = new Set(d.base);
        for (const el of this.scene.elements) {
          if (el.type === "text" && el.containerId) continue;
          const b = sceneBounds(el);
          if (b.minX >= x1 && b.maxX <= x2 && b.minY >= y1 && b.maxY <= y2) this.expandGroup(el).forEach((id) => ids.add(id));
        }
        this.selected = ids;
        this.updatePanel();
        break;
      }
      case "erase":
        this.eraseAt(p);
        break;
    }
    this.requestRender();
  }

  private hover(p: Point): void {
    if (this.tool === "arrow") {
      const t = this.scene.bindableAt(p, this.tol, new Set()) ?? null;
      if (t !== this.bindTarget) {
        this.bindTarget = t;
        this.requestRender();
      }
      return;
    }
    if (this.tool !== "selection" || this.spaceDown) return;
    const sel = this.selectedElements();
    if (sel.length === 1) {
      const el = sel[0];
      if (isLinear(el)) {
        if (this.handlePoints(el).some((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= this.tol * 1.3)) return this.updateCursor("pointer");
        if (this.midpointAt(el, p) >= 0) return this.updateCursor("copy");
      } else if (el.angle === 0) {
        const h = this.handles(el).find(([, [hx, hy]]) => Math.abs(hx - p[0]) <= this.tol && Math.abs(hy - p[1]) <= this.tol);
        if (h) {
          const cursors: Record<Handle, string> = { nw: "nwse-resize", se: "nwse-resize", ne: "nesw-resize", sw: "nesw-resize", n: "ns-resize", s: "ns-resize", e: "ew-resize", w: "ew-resize" };
          return this.updateCursor(cursors[h[0]]);
        }
      }
    }
    this.updateCursor(this.scene.elementAt(p, this.tol) ? "move" : undefined);
  }

  private dragMove(d: Extract<Drag, { kind: "move" }>, p: Point): void {
    const dx = p[0] - d.origin[0],
      dy = p[1] - d.origin[1];
    if (!d.moved) {
      if (Math.hypot(dx, dy) * this.zoom < 2) return;
      d.moved = true;
      // Una flecha que se mueve sola se suelta de las formas que quedan quietas.
      for (const id of d.ids) {
        const el = this.scene.get(id)!;
        if (el.type !== "arrow") continue;
        if (el.startBinding && !d.ids.has(el.startBinding.elementId)) this.scene.bind(el, "start", null);
        if (el.endBinding && !d.ids.has(el.endBinding.elementId)) this.scene.bind(el, "end", null);
      }
    }
    for (const id of d.ids) {
      const el = this.scene.get(id)!;
      const [ox, oy] = d.orig.get(id)!;
      el.x = ox + dx;
      el.y = oy + dy;
      bump(el);
    }
    for (const id of d.ids) {
      const el = this.scene.get(id)!;
      if (!isLinear(el)) this.scene.updateBoundArrows(el, d.ids);
    }
  }

  private dragResize(d: Extract<Drag, { kind: "resize" }>, p: Point, keepRatio: boolean): void {
    const { el, handle, orig } = d;
    let x1 = orig.x,
      y1 = orig.y,
      x2 = orig.x + orig.w,
      y2 = orig.y + orig.h;
    if (handle.includes("w")) x1 = p[0];
    if (handle.includes("e")) x2 = p[0];
    if (handle.includes("n")) y1 = p[1];
    if (handle.includes("s")) y2 = p[1];
    const corner = handle.length === 2;
    if ((keepRatio || el.type === "text" || el.type === "image") && corner && orig.w > 0 && orig.h > 0) {
      const s = Math.max(Math.abs(x2 - x1) / orig.w, Math.abs(y2 - y1) / orig.h);
      const sx = Math.sign(x2 - x1 || 1),
        sy = Math.sign(y2 - y1 || 1);
      if (handle.includes("w")) x1 = x2 - sx * orig.w * s;
      else x2 = x1 + sx * orig.w * s;
      if (handle.includes("n")) y1 = y2 - sy * orig.h * s;
      else y2 = y1 + sy * orig.h * s;
    }
    if (el.type === "text") {
      const scale = Math.abs(x2 - x1) / (orig.w || 1);
      el.fontSize = Math.max(4, Math.round(orig.fontSize * scale * 10) / 10);
      this.scene.measureFreeText(el);
      el.x = handle.includes("w") ? orig.x + orig.w - el.width : orig.x;
      el.y = handle.includes("n") ? orig.y + orig.h - el.height : orig.y;
    } else if (el.type === "freedraw") {
      const map = (v: number, o: number, len: number, a: number, b: number) => a + ((v - o) * (b - a)) / (len || 1);
      setAbsolutePoints(
        el,
        orig.abs.map(([px, py]) => [map(px, orig.x, orig.w, x1, x2), map(py, orig.y, orig.h, y1, y2)]),
      );
    } else {
      Object.assign(el, { x: Math.min(x1, x2), y: Math.min(y1, y2), width: Math.abs(x2 - x1), height: Math.abs(y2 - y1) });
    }
    bump(el);
    this.scene.afterChange(el);
  }

  private onPointerUp(_e: PointerEvent): void {
    const d = this.drag;
    this.drag = null;
    if (!d) return;
    const target = this.bindTarget;
    this.bindTarget = null;
    switch (d.kind) {
      case "pan":
        this.updateCursor();
        this.scheduleSave();
        break;
      case "create":
        if (d.el.width * this.zoom < 3 && d.el.height * this.zoom < 3) {
          this.scene.deleteIds(new Set([d.el.id]));
        } else {
          this.setTool("selection");
          this.setSelection([d.el.id]);
        }
        this.commit();
        break;
      case "linear": {
        const el = d.el;
        const [a, b] = absolutePoints(el);
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.zoom < 5) {
          // Fue un clic (sin arrastrar): se sigue dibujando clic a clic, como en Excalidraw.
          this.multi = { el };
          this.requestRender();
          return;
        } else {
          if (el.type === "arrow" && target) this.scene.bind(el, "end", target, anchorFor(target, this.lastPointer));
          this.scene.updateArrow(el);
          this.setTool("selection");
          this.setSelection([el.id]);
        }
        this.commit();
        break;
      }
      case "freedraw":
        this.commit();
        break;
      case "point": {
        const el = d.el;
        const last = (el.points?.length ?? 0) - 1;
        if (el.type === "arrow" && target && (d.index === 0 || d.index === last)) {
          this.scene.bind(el, d.index === 0 ? "start" : "end", target, anchorFor(target, this.lastPointer));
        }
        this.scene.updateArrow(el);
        this.scene.layoutText(el);
        this.commit();
        break;
      }
      case "move":
      case "resize":
      case "erase":
        this.commit();
        break;
      case "box":
      case "midpoint":
        break;
    }
    this.requestRender();
  }

  /** Índice del tramo cuya asa de punto medio está bajo el puntero, o -1. */
  private midpointAt(el: El, p: Point): number {
    if (el.elbowed) return -1; // en codo el recorrido se calcula solo
    return segmentMidpoints(el).findIndex((q) => Math.hypot(q[0] - p[0], q[1] - p[1]) <= this.tol * 1.3);
  }

  /** Puntos que se pueden arrastrar (en codo, solo los extremos). */
  private handlePoints(el: El): Point[] {
    const pts = absolutePoints(el);
    return el.elbowed ? [pts[0], pts[pts.length - 1]] : pts;
  }

  private eraseAt(p: Point): void {
    const hit = this.scene.elementAt(p, this.tol);
    if (!hit || this.drag?.kind !== "erase") return;
    this.scene.deleteIds(new Set(this.expandGroup(hit)));
    this.drag.changed = true;
  }

  // ------------------------------------------------------------ flecha clic a clic

  /** Formas a las que puede llegar la flecha en este momento. */
  private multiExclude(el: El): Set<string> {
    const exclude = new Set([el.id]);
    // En el primer tramo no se cierra sobre la misma forma de la que sale.
    if ((el.elbowed || (el.points?.length ?? 0) <= 2) && el.startBinding) exclude.add(el.startBinding.elementId);
    return exclude;
  }

  /** El último punto sigue al mouse. */
  private multiMove(p: Point, shift: boolean): void {
    const el = this.multi!.el;
    const pts = absolutePoints(el);
    const n = pts.length;
    pts[n - 1] = shift && !el.elbowed ? snapAngle(pts[n - 2], p) : p;
    setAbsolutePoints(el, pts);
    if (el.type === "arrow") {
      this.bindTarget = this.scene.bindableAt(p, this.tol, this.multiExclude(el)) ?? null;
      this.scene.updateArrow(el);
    }
    bump(el);
    this.requestRender();
  }

  /** Cada clic fija un punto; sobre una forma (o repitiendo el clic) termina. */
  private multiClick(p: Point, shift: boolean): void {
    const el = this.multi!.el;
    const pts = absolutePoints(el);
    const n = pts.length;
    const prev = pts[n - 2];
    const here = shift && !el.elbowed ? snapAngle(prev, p) : p;
    if (Math.hypot(here[0] - prev[0], here[1] - prev[1]) * this.zoom < 6) return this.finishMulti(true);
    const target = el.type === "arrow" ? this.scene.bindableAt(p, this.tol, this.multiExclude(el)) : undefined;
    pts[n - 1] = here;
    if (target || el.elbowed) {
      // En codo el recorrido se calcula solo: el clic marca el final.
      setAbsolutePoints(el, pts);
      if (target) this.scene.bind(el, "end", target, anchorFor(target, p));
      return this.finishMulti(false);
    }
    pts.push(here);
    setAbsolutePoints(el, pts);
    if (el.type === "arrow") this.scene.updateArrow(el);
    bump(el);
  }

  /** Termina la flecha; `dropPreview` quita el punto que seguía al mouse. */
  finishMulti(dropPreview: boolean): void {
    const el = this.multi?.el;
    if (!el) return;
    this.multi = null;
    this.bindTarget = null;
    this.multiEndedAt = performance.now();
    if (dropPreview) {
      const pts = absolutePoints(el);
      // En codo los puntos son el recorrido calculado: se termina donde está el mouse.
      if (el.elbowed) {
        const [a, b] = [pts[0], pts[pts.length - 1]];
        if (Math.hypot(b[0] - a[0], b[1] - a[1]) * this.zoom >= 6) pts.push(b);
      }
      pts.pop();
      if (pts.length >= 2) setAbsolutePoints(el, pts);
      else {
        this.scene.deleteIds(new Set([el.id]));
        this.requestRender();
        return;
      }
    }
    this.scene.updateArrow(el);
    this.scene.layoutText(el);
    this.setTool("selection");
    this.setSelection([el.id]);
    this.commit();
    this.requestRender();
  }

  private onDoubleClick(e: MouseEvent): void {
    // El doble clic que termina una flecha no debe abrir el editor de texto.
    if (performance.now() - this.multiEndedAt < 600) return;
    if (this.tool !== "selection") return;
    const p = this.toScene(e.clientX, e.clientY);
    // Doble clic sobre un punto intermedio lo quita (la flecha se endereza).
    const sel = this.selectedElements();
    if (sel.length === 1 && isLinear(sel[0]) && !sel[0].elbowed) {
      const el = sel[0];
      const pts = absolutePoints(el);
      const i = pts.findIndex((q, k) => k > 0 && k < pts.length - 1 && Math.hypot(q[0] - p[0], q[1] - p[1]) <= this.tol * 1.3);
      if (i > 0) {
        pts.splice(i, 1);
        setAbsolutePoints(el, pts);
        if (el.type === "arrow") this.scene.updateArrow(el);
        else this.scene.layoutText(el);
        bump(el);
        this.commit();
        this.requestRender();
        return;
      }
    }
    const hit = this.scene.elementAt(p, this.tol);
    if (!hit) return this.createTextAt(p);
    if (hit.type === "text") return this.startEditing(hit);
    if (isShape(hit) || hit.type === "arrow") return this.editContainerText(hit);
  }

  private onWheel(e: WheelEvent): void {
    e.preventDefault();
    if (e.ctrlKey || e.metaKey) {
      const factor = Math.exp(-e.deltaY * 0.0015);
      this.zoomAt(this.zoom * factor, e.clientX, e.clientY);
      return;
    }
    const dx = e.shiftKey && !e.deltaX ? e.deltaY : e.deltaX;
    const dy = e.shiftKey && !e.deltaX ? 0 : e.deltaY;
    this.scrollX -= dx / this.zoom;
    this.scrollY -= dy / this.zoom;
    if (this.editing) this.positionEditor();
    this.scheduleSave();
    this.requestRender();
  }

  zoomAt(next: number, sx = window.innerWidth / 2, sy = window.innerHeight / 2): void {
    const z = Math.min(10, Math.max(0.1, next));
    const [px, py] = this.toScene(sx, sy);
    this.zoom = z;
    this.scrollX = sx / z - px;
    this.scrollY = sy / z - py;
    if (this.editing) this.positionEditor();
    this.scheduleSave();
    this.requestRender();
  }

  zoomToFit(): void {
    const b = boundsOf(this.scene.elements);
    if (!b) {
      this.zoom = 1;
      this.scrollX = this.scrollY = 0;
    } else {
      const w = b.maxX - b.minX + 160,
        h = b.maxY - b.minY + 200;
      this.zoom = Math.min(1, Math.max(0.1, Math.min(window.innerWidth / w, window.innerHeight / h)));
      this.scrollX = window.innerWidth / 2 / this.zoom - (b.minX + b.maxX) / 2;
      this.scrollY = window.innerHeight / 2 / this.zoom - (b.minY + b.maxY) / 2;
    }
    this.scheduleSave();
    this.requestRender();
  }

  private updateZoomLabel(): void {
    $("#zoom-label").textContent = `${Math.round(this.zoom * 100)}%`;
  }

  // ------------------------------------------------------------ texto

  private createTextAt(p: Point): void {
    const t = newElement("text", p[0], p[1], this.style);
    const lh = (t.fontSize ?? 20) * (t.lineHeight ?? 1.25);
    t.y = p[1] - lh / 2;
    t.height = lh;
    this.scene.add(t);
    this.startEditing(t);
  }

  private editContainerText(container: El): void {
    let t = this.scene.boundText(container);
    if (!t) {
      t = newElement("text", container.x, container.y, this.style);
      Object.assign(t, {
        containerId: container.id,
        textAlign: "center",
        verticalAlign: "middle",
        strokeColor: container.strokeColor,
        opacity: container.opacity,
      });
      this.scene.add(t, container.id);
      container.boundElements = [...(container.boundElements ?? []), { id: t.id, type: "text" }];
      bump(container);
      this.scene.layoutText(container);
    }
    this.startEditing(t);
  }

  private startEditing(t: El): void {
    this.editing = { id: t.id };
    this.setSelection([]);
    const ed = this.editor;
    ed.value = t.originalText ?? t.text ?? "";
    ed.hidden = false;
    this.positionEditor();
    const focus = () => {
      if (this.editing?.id !== t.id || document.activeElement === ed) return;
      ed.focus();
      ed.setSelectionRange(ed.value.length, ed.value.length);
    };
    focus();
    setTimeout(focus);
    this.requestRender();
  }

  private positionEditor(): void {
    const t = this.scene.get(this.editing?.id);
    if (!t) return;
    const ed = this.editor;
    const z = this.zoom;
    const size = t.fontSize ?? 20;
    const container = this.scene.get(t.containerId);
    ed.style.font = `${size * z}px ${fontStack(t.fontFamily)}`;
    ed.style.lineHeight = String(t.lineHeight ?? 1.25);
    ed.style.color = t.strokeColor;
    ed.style.textAlign = t.textAlign ?? "left";
    let x = t.x,
      w = Math.max(t.width, size);
    if (container && !isLinear(container)) {
      const inner = innerBox(container);
      x = inner.x + TEXT_PADDING;
      w = inner.w - TEXT_PADDING * 2;
      ed.classList.add("wrap");
    } else {
      ed.classList.remove("wrap");
      w += size;
      if (t.textAlign === "center") x -= size / 2;
      else if (t.textAlign === "right") x -= size;
    }
    const [sx, sy] = this.toScreen([x, t.y]);
    ed.style.left = `${sx}px`;
    ed.style.top = `${sy}px`;
    ed.style.width = `${w * z}px`;
    ed.style.height = `${Math.max(t.height, size * (t.lineHeight ?? 1.25)) * z}px`;
  }

  private onEditorInput(): void {
    const t = this.scene.get(this.editing?.id);
    if (!t) return;
    t.originalText = this.editor.value;
    const container = this.scene.get(t.containerId);
    if (container) this.scene.afterChange(container);
    else {
      const prevW = t.width;
      this.scene.measureFreeText(t);
      if (t.textAlign === "center") t.x -= (t.width - prevW) / 2;
      else if (t.textAlign === "right") t.x -= t.width - prevW;
      this.scene.afterChange(t);
    }
    this.positionEditor();
    this.requestRender();
  }

  finishEditing(): void {
    const id = this.editing?.id;
    if (!id) return;
    this.editing = null;
    this.editor.hidden = true;
    this.editor.blur();
    const t = this.scene.get(id);
    if (t) {
      const container = this.scene.get(t.containerId);
      if (!(t.originalText ?? "").trim()) {
        this.scene.deleteIds(new Set([t.id]));
        if (container) this.setSelection([container.id]);
      } else {
        this.setSelection([container ? container.id : t.id]);
      }
    }
    if (this.tool === "text") this.setTool("selection");
    this.commit();
    this.requestRender();
  }

  // ------------------------------------------------------------ acciones

  deleteSelected(): void {
    if (!this.selected.size) return;
    this.scene.deleteIds(this.selected);
    this.setSelection([]);
    this.commit();
  }

  duplicateSelected(): void {
    const ids = this.scene.withAttached(this.selected);
    const source = this.scene.elements.filter((el) => ids.has(el.id));
    if (!source.length) return;
    this.insertClones(cloneWithNewIds(source, 20, 20));
  }

  private insertClones(clones: El[]): void {
    for (const c of clones) this.scene.add(c);
    repairReferences(this.scene.elements);
    for (const c of clones) if (c.type === "arrow") this.scene.updateArrow(c);
    this.setSelection(clones.filter((c) => !(c.type === "text" && c.containerId)).map((c) => c.id));
    this.commit();
    this.requestRender();
  }

  selectAll(): void {
    this.setTool("selection");
    this.setSelection(this.scene.elements.filter((el) => !(el.type === "text" && el.containerId)).map((el) => el.id));
  }

  private reorder(toFront: boolean): void {
    const ids = this.scene.withAttached(this.selected);
    const sel = this.scene.elements.filter((el) => ids.has(el.id));
    const rest = this.scene.elements.filter((el) => !ids.has(el.id));
    this.scene.setElements(toFront ? [...rest, ...sel] : [...sel, ...rest]);
    this.commit();
    this.requestRender();
  }

  private group(): void {
    const sel = this.selectedElements();
    if (sel.length < 2) return;
    const gid = randomId();
    for (const id of this.scene.withAttached(this.selected)) {
      const el = this.scene.get(id)!;
      el.groupIds = [...el.groupIds, gid];
      bump(el);
    }
    this.commit();
  }

  private ungroup(): void {
    for (const id of this.scene.withAttached(this.selected)) {
      const el = this.scene.get(id)!;
      if (el.groupIds.length) {
        el.groupIds = el.groupIds.slice(0, -1);
        bump(el);
      }
    }
    this.commit();
  }

  private nudge(dx: number, dy: number): void {
    const ids = this.scene.withAttached(this.selected);
    for (const id of ids) {
      const el = this.scene.get(id)!;
      el.x += dx;
      el.y += dy;
      bump(el);
      if (el.type === "arrow") {
        if (el.startBinding && !ids.has(el.startBinding.elementId)) this.scene.bind(el, "start", null);
        if (el.endBinding && !ids.has(el.endBinding.elementId)) this.scene.bind(el, "end", null);
      }
    }
    for (const id of ids) {
      const el = this.scene.get(id)!;
      if (!isLinear(el)) this.scene.updateBoundArrows(el, ids);
    }
    this.commit();
    this.requestRender();
  }

  clearCanvas(): void {
    this.newBlank("");
    this.toast("Lienzo nuevo. Ctrl+Z recupera el dibujo anterior.");
  }

  /** Lienzo vacío con nombre (lo usa también "Nuevo" de Drive). */
  newBlank(name: string): void {
    this.scene.setElements([]);
    this.setSelection([]);
    this.fileName = name;
    this.fileHandle = null;
    this.files = {};
    this.setSource({});
    this.updateTitle();
    this.commit();
    this.requestRender();
  }

  sceneJson(): string {
    return JSON.stringify(serializeExcalidraw(this.scene.elements, this.background, this.files), null, 2);
  }

  /** Cambió el archivo o su estado en Drive: actualiza título y guardado local. */
  /**
   * Dónde vive el dibujo abierto (Drive, carpeta de la PC o la nube). Cada uno
   * guarda solo; los que dejan de corresponder se desconectan.
   */
  setSource(source: DocSource): void {
    this.driveFile = source.drive ?? null;
    this.localFile = source.local ?? null;
    this.cloudFile = source.cloud ?? null;
    if (!source.drive) this.drive?.detach();
    if (!source.local) this.library?.detach();
    if (!source.cloud) this.cloud?.detach();
  }

  /** Guarda lo pendiente del dibujo abierto, esté donde esté. */
  async flushAll(): Promise<boolean> {
    const results = await Promise.all([this.drive?.saveNow(), this.library?.saveNow(), this.cloud?.saveNow()]);
    return results.every((r) => r !== false);
  }

  /** Reemplaza el dibujo por una versión que llegó de otro equipo (mantiene vista y selección). */
  applyRemoteScene(elements: El[], files: Record<string, unknown>, background?: string): void {
    this.scene.setElements(elements);
    this.files = { ...this.files, ...files };
    registerFiles(this.files);
    if (background) this.setBackground(background);
    for (const id of [...this.selected]) if (!this.scene.get(id)) this.selected.delete(id);
    if (this.editing && !this.scene.get(this.editing.id)) this.finishEditing();
    this.commit();
    this.updatePanel();
    this.requestRender();
  }

  afterFileChange(): void {
    this.updateTitle();
    this.scheduleSave();
  }

  private setBackground(color: string): void {
    this.background = color;
    document.body.style.background = color;
    ($("#bg-color") as HTMLInputElement).value = /^#[0-9a-f]{6}$/i.test(color) ? color : "#ffffff";
  }

  // ------------------------------------------------------------ archivos

  /** Carga el contenido de un .excalidraw (reemplaza la escena; se puede deshacer). */
  loadFileText(text: string, name: string, source: DocSource = {}): ImportResult | null {
    try {
      const result = parseExcalidraw(text);
      this.scene.setElements(result.elements);
      this.files = result.files;
      registerFiles(this.files);
      this.setBackground(result.viewBackgroundColor ?? "#ffffff");
      this.setSelection([]);
      this.fileName = name;
      this.fileHandle = null;
      this.setSource(source);
      this.updateTitle();
      this.commit();
      this.zoomToFit();
      let msg = `Se abrieron ${result.elements.length} elementos de "${name}".`;
      if (result.specialCount) {
        msg += ` ${result.specialCount} se muestran y se conservan sin edición de contenido (${describeCounts(result.special)}).`;
      }
      if (result.ignoredCount) msg += ` Se descartaron ${result.ignoredCount} entradas no válidas.`;
      this.toast(msg);
      return result;
    } catch (err) {
      this.toast(err instanceof ImportError ? err.message : `No se pudo abrir: ${String(err)}`, true);
      return null;
    }
  }

  async openFile(): Promise<void> {
    const w = window as any;
    if (w.showOpenFilePicker) {
      try {
        const [handle] = await w.showOpenFilePicker({
          types: [{ description: "Dibujo Excalidraw", accept: { "application/json": [".excalidraw", ".json"] } }],
        });
        const file: File = await handle.getFile();
        if (this.loadFileText(await file.text(), file.name)) this.fileHandle = handle;
        return;
      } catch (err) {
        if ((err as Error).name === "AbortError") return;
      }
    }
    $<HTMLInputElement>("#file-input").click();
  }

  private baseName(): string {
    return (this.fileName || "diagrama").replace(/\.(excalidraw|json)$/i, "");
  }

  async saveFile(saveAs = false): Promise<void> {
    // Un dibujo de Drive se guarda en Drive; "Guardar como" baja una copia local.
    if (this.driveFile && !saveAs) return this.drive.saveShortcut();
    if (this.localFile && !saveAs) return this.library.saveShortcut();
    if (this.cloudFile && !saveAs) return this.cloud.saveShortcut();
    const copyOnly = !!this.driveFile || !!this.localFile || !!this.cloudFile;
    const json = this.sceneJson();
    const blob = new Blob([json], { type: "application/json" });
    const w = window as any;
    try {
      if (this.fileHandle && !saveAs && this.fileHandle.createWritable) {
        await this.writeHandle(this.fileHandle, blob);
        this.toast(`Guardado en "${this.fileName}".`);
        return;
      }
      if (w.showSaveFilePicker) {
        const handle = await w.showSaveFilePicker({
          suggestedName: `${this.baseName()}.excalidraw`,
          types: [{ description: "Dibujo Excalidraw", accept: { "application/json": [".excalidraw"] } }],
        });
        await this.writeHandle(handle, blob);
        if (copyOnly) return this.toast(`Copia local guardada como "${handle.name}".`);
        this.fileHandle = handle;
        this.fileName = handle.name;
      } else {
        const name = `${this.baseName()}.excalidraw`;
        download(blob, name);
        if (copyOnly) return this.toast(`Copia local descargada como "${name}".`);
        this.fileName = name;
      }
      this.updateTitle();
      this.scheduleSave();
      this.toast(`Guardado como "${this.fileName}".`);
    } catch (err) {
      if ((err as Error).name !== "AbortError") this.toast(`No se pudo guardar: ${String(err)}`, true);
    }
  }

  private async writeHandle(handle: any, blob: Blob): Promise<void> {
    const writable = await handle.createWritable();
    await writable.write(blob);
    await writable.close();
  }

  private exportElements(): El[] {
    return this.scene.elements;
  }

  async exportImage(kind: "png" | "svg" | "drawio"): Promise<void> {
    const els = this.exportElements();
    if (!els.length) return this.toast("No hay nada para exportar.", true);
    const blob =
      kind === "png"
        ? await exportPng(els, this.background)
        : kind === "svg"
          ? new Blob([exportSvg(els, this.background)], { type: "image/svg+xml" })
          : new Blob([toDrawio(els, this.files, this.background, this.baseName())], { type: "application/vnd.jgraph.mxfile" });
    const name = `${this.baseName()}.${kind}`;
    const w = window as any;
    try {
      if (w.showSaveFilePicker) {
        const handle = await w.showSaveFilePicker({
          suggestedName: name,
          types: [{ description: kind === "drawio" ? "draw.io / diagrams.net" : kind.toUpperCase(), accept: { [blob.type]: [`.${kind}`] } }],
        });
        await this.writeHandle(handle, blob);
      } else {
        download(blob, name);
      }
      this.toast(`Exportado ${name}.`);
    } catch (err) {
      if ((err as Error).name !== "AbortError") this.toast(`No se pudo exportar: ${String(err)}`, true);
    }
  }

  private updateTitle(): void {
    $("#file-name").textContent = this.fileName;
    document.title = this.fileName ? `${this.fileName} — LM Diagram` : "LM Diagram";
  }

  toast(msg: string, error = false): void {
    const el = $("#toast");
    el.textContent = msg;
    el.classList.toggle("error", error);
    el.hidden = false;
    clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => (el.hidden = true), error ? 6000 : 4500);
  }

  // ------------------------------------------------------------ portapapeles

  private onCopy(e: ClipboardEvent, cut: boolean): void {
    if (this.editing || isFormTarget(e.target) || !this.selected.size) return;
    const ids = this.scene.withAttached(this.selected);
    const elements = this.scene.elements.filter((el) => ids.has(el.id));
    const { files } = serializeExcalidraw(elements, this.background, this.files);
    e.clipboardData?.setData("text/plain", JSON.stringify({ type: "excalidraw/clipboard", elements, files }));
    e.preventDefault();
    if (cut) this.deleteSelected();
  }

  private onPaste(e: ClipboardEvent): void {
    // El botón del medio nunca pega (algunos sistemas y ratones pegan con él).
    if (performance.now() - this.middleAt < 1500) {
      e.preventDefault();
      e.stopImmediatePropagation();
      return;
    }
    if (this.editing || isFormTarget(e.target)) return;
    const text = e.clipboardData?.getData("text/plain") ?? "";
    if (!text) return;
    e.preventDefault();
    if (/^\s*\{/.test(text) && /"type"\s*:\s*"excalidraw/.test(text)) {
      try {
        const result = parseExcalidraw(text);
        const b = boundsOf(result.elements);
        if (!b) return;
        const [px, py] = this.lastPointer;
        const clones = cloneWithNewIds(result.elements, px - (b.minX + b.maxX) / 2, py - (b.minY + b.maxY) / 2);
        Object.assign(this.files, result.files);
        registerFiles(this.files);
        this.setTool("selection");
        this.insertClones(clones);
        return;
      } catch {
        /* no era una escena: se pega como texto */
      }
    }
    const t = newElement("text", this.lastPointer[0], this.lastPointer[1], this.style);
    t.originalText = text.replace(/\r\n/g, "\n");
    this.scene.add(t);
    this.scene.measureFreeText(t);
    this.setTool("selection");
    this.setSelection([t.id]);
    this.commit();
    this.requestRender();
  }

  // ------------------------------------------------------------ teclado

  private onKeyDown(e: KeyboardEvent): void {
    if (e.target === this.editor) {
      if (e.key === "Escape" || (e.key === "Enter" && (e.ctrlKey || e.metaKey))) {
        e.preventDefault();
        this.finishEditing();
      }
      return;
    }
    if (isFormTarget(e.target)) return;
    if (this.multi) {
      if (e.key === "Escape" || e.key === "Enter") {
        e.preventDefault();
        this.finishMulti(true);
        return;
      }
      if (e.key !== "Shift" && e.key !== " ") this.finishMulti(true);
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!$("#help").hidden) {
      if (e.key === "Escape") $("#help").hidden = true;
      return;
    }
    if (e.key === " " && !this.spaceDown) {
      this.spaceDown = true;
      this.updateCursor();
      e.preventDefault();
      return;
    }
    if (ctrl) {
      const actions: Record<string, () => void> = {
        z: () => (e.shiftKey ? this.redo() : this.undo()),
        y: () => this.redo(),
        d: () => this.duplicateSelected(),
        a: () => this.selectAll(),
        s: () => void this.saveFile(e.shiftKey),
        o: () => void this.openFile(),
        g: () => (e.shiftKey ? this.ungroup() : this.group()),
        "=": () => this.zoomAt(this.zoom * 1.2),
        "+": () => this.zoomAt(this.zoom * 1.2),
        "-": () => this.zoomAt(this.zoom / 1.2),
        "0": () => this.zoomAt(1),
        "]": () => this.reorder(true),
        "}": () => this.reorder(true),
        "[": () => this.reorder(false),
        "{": () => this.reorder(false),
      };
      const fn = actions[key];
      if (fn) {
        e.preventDefault();
        fn();
      }
      return;
    }
    if (e.key === "Delete" || e.key === "Backspace") {
      e.preventDefault();
      return this.deleteSelected();
    }
    if (e.key === "Escape") {
      if (this.tool !== "selection") this.setTool("selection");
      else this.setSelection([]);
      return;
    }
    if (e.key === "Enter" && this.selected.size === 1) {
      const el = this.selectedElements()[0];
      e.preventDefault();
      if (el.type === "text") return this.startEditing(el);
      if (isShape(el) || el.type === "arrow") return this.editContainerText(el);
      return;
    }
    if (e.key.startsWith("Arrow") && this.selected.size) {
      e.preventDefault();
      const s = e.shiftKey ? 10 : 1;
      const [dx, dy] = { ArrowLeft: [-s, 0], ArrowRight: [s, 0], ArrowUp: [0, -s], ArrowDown: [0, s] }[e.key] ?? [0, 0];
      return this.nudge(dx, dy);
    }
    if (e.shiftKey && (e.code === "Digit1")) return this.zoomToFit();
    if (e.key === "?") {
      $("#help").hidden = false;
      return;
    }
    if (e.altKey) return;
    const tool = TOOL_KEYS[key];
    if (tool && !e.shiftKey) this.setTool(tool);
  }

  // ------------------------------------------------------------ panel de propiedades

  private buildPanel(): void {
    const swatch = (prop: "strokeColor" | "backgroundColor", colors: string[]) => {
      const box = document.querySelector(`[data-swatches="${prop}"]`)!;
      for (const c of colors) {
        const b = document.createElement("button");
        b.className = `swatch${c === "transparent" ? " transparent" : ""}`;
        b.style.background = c === "transparent" ? "" : c;
        b.title = c === "transparent" ? "Transparente" : c;
        b.dataset.value = c;
        b.onclick = () => this.applyProp(prop, c);
        box.appendChild(b);
      }
      const input = document.createElement("input");
      input.type = "color";
      input.title = "Otro color";
      input.oninput = () => this.applyProp(prop, input.value, false);
      input.onchange = () => this.commit();
      box.appendChild(input);
    };
    swatch("strokeColor", STROKE_COLORS);
    swatch("backgroundColor", BG_COLORS);

    const options = (prop: string, values: [unknown, string, string?][]) => {
      const box = document.querySelector(`[data-options="${prop}"]`)!;
      for (const [value, label, title] of values) {
        const b = document.createElement("button");
        b.innerHTML = label;
        b.title = title ?? "";
        b.dataset.value = JSON.stringify(value);
        b.onclick = () => this.applyProp(prop, value);
        box.appendChild(b);
      }
    };
    options("fillStyle", [["hachure", "▨", "Rayado"], ["cross-hatch", "▦", "Cuadriculado"], ["solid", "■", "Sólido"]]);
    options("strokeWidth", [[1, "━", "Fino"], [2, "<b>━</b>", "Medio"], [4, "<b style='font-size:18px'>━</b>", "Grueso"]]);
    options("strokeStyle", [["solid", "───", "Continuo"], ["dashed", "‒ ‒ ‒", "Discontinuo"], ["dotted", "···", "Punteado"]]);
    options("roughness", [[0, "Liso", "Líneas limpias"], [1, "A mano", "Dibujado a mano"], [2, "Más", "Muy a mano"]]);
    options("roundness", [[false, "┌", "Esquinas rectas"], [true, "╭", "Esquinas redondeadas"]]);
    options("arrowType", [
      ["sharp", "<svg viewBox='0 0 24 24'><path d='M4 19L19 5M12 5h7v7'/></svg>", "Recta (al doblarla queda en ángulo)"],
      ["round", "<svg viewBox='0 0 24 24'><path d='M4 19C6 8 12 5 19 5M14 3l5 2-2 5'/></svg>", "Curva (al doblarla queda curva)"],
      ["elbow", "<svg viewBox='0 0 24 24'><path d='M4 19h7V5h8M15 2l4 3-4 3'/></svg>", "Codo (ángulos rectos, se acomoda sola)"],
    ]);
    options("fontSize", [[16, "S"], [20, "M"], [28, "L"], [36, "XL"]]);
    options("fontFamily", [[1, "Mano", "Manuscrita"], [2, "Normal", "Sans serif"], [3, "Código", "Monoespaciada"]]);
    options("textAlign", [["left", "⇤", "Izquierda"], ["center", "↔", "Centro"], ["right", "⇥", "Derecha"]]);

    for (const prop of ["startArrowhead", "endArrowhead"] as const) {
      const sel = document.querySelector<HTMLSelectElement>(`[data-select="${prop}"]`)!;
      for (const [value, label] of ARROWHEADS) {
        const o = document.createElement("option");
        o.value = value;
        o.textContent = `${prop === "startArrowhead" ? "Inicio" : "Final"}: ${label}`;
        sel.appendChild(o);
      }
      sel.onchange = () => this.applyProp(prop, sel.value || null);
    }
    const range = document.querySelector<HTMLInputElement>('[data-range="opacity"]')!;
    range.oninput = () => this.applyProp("opacity", Number(range.value), false);
    range.onchange = () => this.commit();

    document.querySelectorAll<HTMLButtonElement>("[data-cmd]").forEach((b) => {
      b.onclick = () => {
        const cmd = b.dataset.cmd;
        if (cmd === "delete") this.deleteSelected();
        if (cmd === "duplicate") this.duplicateSelected();
        if (cmd === "front") this.reorder(true);
        if (cmd === "back") this.reorder(false);
      };
    });
  }

  /** Elementos a los que se aplican los cambios de estilo (incluye su texto). */
  private styleTargets(): El[] {
    const ids = this.scene.withBoundText(this.selected);
    return this.scene.elements.filter((el) => ids.has(el.id));
  }

  private applyProp(prop: string, value: unknown, record = true): void {
    (this.style as unknown as Record<string, unknown>)[prop] = value;
    this.saveStyle();
    const textProps = ["fontSize", "fontFamily", "textAlign"];
    for (const el of this.styleTargets()) {
      if (!isEditable(el) && prop !== "opacity") continue; // imágenes, frames…: solo opacidad
      if (textProps.includes(prop)) {
        if (el.type !== "text") continue;
        if (prop === "textAlign" && el.containerId && isLinear(this.scene.get(el.containerId)!)) continue;
        (el as unknown as Record<string, unknown>)[prop] = value;
        bump(el);
        if (!el.containerId) {
          const prevW = el.width;
          this.scene.measureFreeText(el);
          if (prop !== "textAlign" && el.textAlign === "center") el.x -= (el.width - prevW) / 2;
        }
        this.scene.afterChange(el);
        continue;
      }
      if (prop === "roundness") {
        if (el.type === "text" || el.type === "ellipse" || el.type === "freedraw" || el.type === "arrow") continue;
        el.roundness = value ? { type: isLinear(el) ? 2 : 3 } : null;
      } else if (prop === "arrowType") {
        if (el.type !== "arrow") continue;
        const wasElbow = !!el.elbowed;
        el.elbowed = value === "elbow";
        el.roundness = value === "round" ? { type: 2 } : null;
        if (el.elbowed) this.scene.routeElbow(el);
        else if (wasElbow) this.scene.updateArrow(el);
      } else if (prop === "startArrowhead" || prop === "endArrowhead") {
        if (el.type !== "arrow") continue;
        el[prop] = value as string | null;
      } else if (prop === "backgroundColor") {
        if (el.type === "text" || el.type === "freedraw" || el.type === "arrow") continue;
        el.backgroundColor = value as string;
      } else if (el.type === "text" && prop !== "strokeColor" && prop !== "opacity") {
        continue;
      } else {
        (el as unknown as Record<string, unknown>)[prop] = value;
      }
      bump(el);
    }
    if (record) this.commit();
    this.updatePanel();
    this.requestRender();
  }

  private updatePanel(): void {
    const panel = $("#props");
    const sel = this.selectedElements();
    const types = new Set<ElementType | string>(sel.map((el) => el.type));
    for (const el of sel) if (this.scene.boundText(el)) types.add("text");
    const drawingTool = ["rectangle", "diamond", "ellipse", "arrow", "line", "freedraw", "text"].includes(this.tool);
    if (drawingTool) types.add(this.tool);
    if (!types.size || this.editing) {
      panel.hidden = true;
      return;
    }
    panel.hidden = false;
    const any = (...t: string[]) => t.some((x) => types.has(x));
    const drawable = any("rectangle", "diamond", "ellipse", "arrow", "line", "freedraw");
    const show: Record<string, boolean> = {
      strokeColor: drawable || any("text"),
      backgroundColor: any("rectangle", "diamond", "ellipse", "line"),
      fillStyle: any("rectangle", "diamond", "ellipse", "line"),
      strokeWidth: drawable,
      strokeStyle: any("rectangle", "diamond", "ellipse", "arrow", "line"),
      roughness: any("rectangle", "diamond", "ellipse", "arrow", "line"),
      roundness: any("rectangle", "diamond", "line"),
      arrowType: any("arrow"),
      arrowheads: any("arrow"),
      fontSize: any("text"),
      fontFamily: any("text"),
      textAlign: any("text"),
      opacity: true,
      actions: sel.length > 0,
    };
    panel.querySelectorAll<HTMLElement>("section[data-prop]").forEach((s) => (s.hidden = !show[s.dataset.prop!]));

    // Valor mostrado: el del primer elemento seleccionado que lo tenga, o el estilo actual.
    const first = sel[0];
    const firstText = sel.map((el) => (el.type === "text" ? el : this.scene.boundText(el))).find(Boolean);
    const current = (prop: string): unknown => {
      const source = ["fontSize", "fontFamily", "textAlign"].includes(prop) ? firstText : first;
      if (!source) return (this.style as unknown as Record<string, unknown>)[prop];
      if (prop === "roundness") return !!source.roundness;
      if (prop === "arrowType") return source.type === "arrow" ? arrowTypeOf(source) : this.style.arrowType;
      return (source as unknown as Record<string, unknown>)[prop];
    };
    panel.querySelectorAll<HTMLButtonElement>("[data-swatches] .swatch").forEach((b) => {
      const prop = (b.parentElement as HTMLElement).dataset.swatches!;
      b.classList.toggle("active", String(current(prop)).toLowerCase() === b.dataset.value);
    });
    panel.querySelectorAll<HTMLButtonElement>("[data-options] button").forEach((b) => {
      const prop = (b.parentElement as HTMLElement).dataset.options!;
      b.classList.toggle("active", JSON.stringify(current(prop)) === b.dataset.value);
    });
    for (const prop of ["startArrowhead", "endArrowhead"]) {
      const s = panel.querySelector<HTMLSelectElement>(`[data-select="${prop}"]`)!;
      s.value = (current(prop) as string) ?? "";
    }
    panel.querySelector<HTMLInputElement>('[data-range="opacity"]')!.value = String(current("opacity") ?? 100);
  }

  // ------------------------------------------------------------ eventos de la interfaz

  private bindUi(): void {
    const c = this.canvas;
    c.addEventListener("pointerdown", (e) => this.onPointerDown(e));
    c.addEventListener("pointermove", (e) => this.onPointerMove(e));
    c.addEventListener("pointerup", (e) => this.onPointerUp(e));
    c.addEventListener("pointercancel", (e) => this.onPointerUp(e));
    c.addEventListener("dblclick", (e) => this.onDoubleClick(e));
    c.addEventListener("wheel", (e) => this.onWheel(e), { passive: false });
    c.addEventListener("contextmenu", (e) => e.preventDefault());
    // Botón del medio en cualquier parte: sin pegado ni autodesplazamiento del navegador.
    for (const type of ["mousedown", "mouseup", "auxclick"] as const) {
      window.addEventListener(
        type,
        (e) => {
          if (e.button !== 1) return;
          e.preventDefault();
          this.middleAt = performance.now();
        },
        { capture: true },
      );
    }
    window.addEventListener("resize", () => this.resize());
    window.addEventListener("keydown", (e) => this.onKeyDown(e));
    window.addEventListener("keyup", (e) => {
      if (e.key === " ") {
        this.spaceDown = false;
        this.updateCursor();
      }
    });
    window.addEventListener("copy", (e) => this.onCopy(e, false));
    window.addEventListener("cut", (e) => this.onCopy(e, true));
    window.addEventListener("paste", (e) => this.onPaste(e));
    window.addEventListener("beforeunload", () => this.saveLocal());
    window.addEventListener("dragover", (e) => e.preventDefault());
    window.addEventListener("drop", async (e) => {
      e.preventDefault();
      const file = e.dataTransfer?.files?.[0];
      if (!file) return;
      if (this.loadFileText(await file.text(), file.name)) this.fileHandle = null;
    });

    this.editor.addEventListener("input", () => this.onEditorInput());
    this.editor.addEventListener("blur", () => this.finishEditing());

    document.querySelectorAll<HTMLButtonElement>("[data-tool]").forEach((b) => {
      b.onclick = () => this.setTool(b.dataset.tool as Tool);
    });
    const menu = $("#menu");
    $("#menu-btn").onclick = (e) => {
      e.stopPropagation();
      menu.hidden = !menu.hidden;
    };
    document.addEventListener("click", (e) => {
      if (!menu.contains(e.target as Node) && e.target !== $("#menu-btn")) menu.hidden = true;
    });
    menu.querySelectorAll<HTMLButtonElement>("[data-action]").forEach((b) => {
      b.onclick = () => {
        menu.hidden = true;
        const a = b.dataset.action;
        if (a === "new") this.clearCanvas();
        if (a === "open") void this.openFile();
        if (a === "save") void this.saveFile();
        if (a === "save-as") void this.saveFile(true);
        if (a === "export-png") void this.exportImage("png");
        if (a === "export-svg") void this.exportImage("svg");
        if (a === "export-drawio") void this.exportImage("drawio");
        if (a === "help") $("#help").hidden = false;
        if (a === "drive") this.drive.open();
      };
    });
    const bg = $<HTMLInputElement>("#bg-color");
    bg.oninput = () => {
      this.setBackground(bg.value);
      this.scheduleSave();
      this.drive.onChange();
      this.library.onChange();
      this.cloud.onChange();
      this.requestRender();
    };
    const input = $<HTMLInputElement>("#file-input");
    input.onchange = async () => {
      const file = input.files?.[0];
      input.value = "";
      if (file && this.loadFileText(await file.text(), file.name)) this.fileHandle = null;
    };
    $("#help-btn").onclick = () => ($("#help").hidden = false);
    $("#help-close").onclick = () => ($("#help").hidden = true);
    $("#help").onclick = (e) => {
      if (e.target === $("#help")) $("#help").hidden = true;
    };
    $("#zoom-in").onclick = () => this.zoomAt(this.zoom * 1.2);
    $("#zoom-out").onclick = () => this.zoomAt(this.zoom / 1.2);
    $("#zoom-label").onclick = () => this.zoomAt(1);
    $("#zoom-fit").onclick = () => this.zoomToFit();
    $("#undo").onclick = () => this.undo();
    $("#redo").onclick = () => this.redo();
  }
}

function snapAngle(origin: Point, p: Point): Point {
  const dx = p[0] - origin[0],
    dy = p[1] - origin[1];
  const len = Math.hypot(dx, dy);
  const step = Math.PI / 12;
  const a = Math.round(Math.atan2(dy, dx) / step) * step;
  return [origin[0] + Math.cos(a) * len, origin[1] + Math.sin(a) * len];
}

function isFormTarget(t: EventTarget | null): boolean {
  return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
}

function download(blob: Blob, name: string): void {
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

