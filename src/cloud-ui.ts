// "Mi cuenta": iniciar sesión, árbol de carpetas y subcarpetas en la nube,
// abrir diagramas con un clic y sincronizarlos entre equipos (guardado
// automático, avisos en tiempo real y combinación de cambios simultáneos).

import type { CloudBackend, CloudChange, CloudDiagram, CloudFolder, CloudUser } from "./cloud";
import { parseExcalidraw, type ImportResult } from "./excalidraw";
import { mergeElements } from "./merge";
import type { El } from "./types";

/** Diagrama abierto que vive en la nube. */
export interface CloudDoc {
  id: string;
  name: string;
  version: number;
  /** Hay cambios todavía no subidos. */
  pending?: boolean;
}

export interface DocSource {
  drive?: import("./drive-ui").DriveDoc;
  local?: import("./library-ui").LocalDoc;
  cloud?: CloudDoc;
}

/** Lo que la nube necesita de la app. */
export interface CloudHost {
  fileName: string;
  cloudFile: CloudDoc | null;
  files: Record<string, unknown>;
  scene: { elements: El[] };
  sceneJson(): string;
  loadFileText(text: string, name: string, source?: DocSource): ImportResult | null;
  applyRemoteScene(elements: El[], files: Record<string, unknown>, background?: string): void;
  newBlank(name: string): void;
  setSource(source: DocSource): void;
  flushAll(): Promise<boolean>;
  afterFileChange(): void;
  toast(msg: string, error?: boolean): void;
}

type Status = "" | "saving" | "saved" | "pending" | "error";

const AUTOSAVE_DELAY = 1000;
const RETRY_DELAY = 15000;
const OPEN_KEY = "lm-diagram:nube-abiertas";

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

const clean = (s: string) => s.trim().replace(/\.excalidraw$/i, "").slice(0, 200);
const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });

function download(text: string, name: string): void {
  const url = URL.createObjectURL(new Blob([text], { type: "application/json" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export class CloudUi {
  user: CloudUser | null = null;
  private folders: CloudFolder[] = [];
  private diagrams: CloudDiagram[] = [];
  private loaded = false;
  private loading = false;
  private openFolders = new Set<string>();
  private showTrash = false;
  private status: Status = "";
  private lastSaved = "";
  private base: El[] = [];
  private saveTimer = 0;
  private retryTimer = 0;
  private saving: Promise<boolean> | null = null;
  private unsubscribe: (() => void) | null = null;
  private renderTimer = 0;
  private statusEl = $<HTMLElement>("#cloud-status");
  private modal: HTMLElement | null = null;
  /** La biblioteca la redibuja cuando cambia algo. */
  rerender: () => void = () => undefined;

  constructor(
    private app: CloudHost,
    readonly backend: CloudBackend | null,
  ) {
    try {
      this.openFolders = new Set(JSON.parse(localStorage.getItem(OPEN_KEY) ?? "[]"));
    } catch {
      /* sin carpetas abiertas guardadas */
    }
  }

  get configured(): boolean {
    return !!this.backend;
  }

  async init(): Promise<void> {
    this.statusEl.onclick = () => this.openLibrary?.();
    const doc = this.app.cloudFile;
    if (doc) {
      if (!doc.pending) {
        this.lastSaved = this.app.sceneJson();
        this.base = structuredClone(this.app.scene.elements);
      }
      this.setStatus(doc.pending ? "pending" : "saved");
    }
    window.addEventListener("online", () => void this.saveNow());
    window.addEventListener("beforeunload", (e) => {
      if (this.app.cloudFile?.pending) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    if (!this.backend) return;
    this.backend.onAuth((user, event) => {
      if (event === "PASSWORD_RECOVERY") this.showAuth("reset");
      if (user?.id !== this.user?.id) void this.setUser(user);
    });
    await this.setUser(await this.backend.currentUser().catch(() => null));
  }

  /** La biblioteca registra cómo abrirse (para el indicador de estado). */
  openLibrary?: () => void;

  private async setUser(user: CloudUser | null): Promise<void> {
    this.unsubscribe?.();
    this.unsubscribe = null;
    this.user = user;
    this.folders = [];
    this.diagrams = [];
    this.loaded = false;
    if (!user) {
      if (this.app.cloudFile) {
        // Sin sesión, el diagrama abierto queda como dibujo sin guardar en ningún lado.
        this.app.setSource({});
        this.detach();
      }
      this.rerender();
      return;
    }
    this.unsubscribe = this.backend!.subscribe(user.id, (c) => this.onRemoteChange(c));
    await this.refresh();
    await this.resyncOpenDoc();
  }

  // ---------------------------------------------------------------- datos

  async refresh(): Promise<void> {
    if (!this.user || !this.backend) return;
    this.loading = true;
    this.rerender();
    try {
      const { folders, diagrams } = await this.backend.list();
      this.folders = folders;
      this.diagrams = diagrams;
      this.loaded = true;
    } catch (err) {
      this.app.toast((err as Error).message, true);
    } finally {
      this.loading = false;
      this.rerender();
    }
  }

  private folder(id: string | null): CloudFolder | undefined {
    return id ? this.folders.find((f) => f.id === id) : undefined;
  }

  private pathOf(folderId: string | null): string {
    const parts: string[] = [];
    let f = this.folder(folderId);
    while (f) {
      parts.unshift(f.name);
      f = this.folder(f.parent_id);
    }
    return parts.join(" / ");
  }

  private isInside(folderId: string | null, ancestorId: string): boolean {
    let f = this.folder(folderId);
    while (f) {
      if (f.id === ancestorId) return true;
      f = this.folder(f.parent_id);
    }
    return false;
  }

  private onRemoteChange(c: CloudChange): void {
    const id = c.row.id;
    if (!id) return;
    const list = (c.table === "folders" ? this.folders : this.diagrams) as { id: string }[];
    const i = list.findIndex((x) => x.id === id);
    if (c.type === "DELETE") {
      if (i >= 0) list.splice(i, 1);
    } else if (i >= 0) {
      Object.assign(list[i], c.row);
    } else {
      list.push(c.row as never);
    }
    const doc = this.app.cloudFile;
    if (c.table === "diagrams" && doc && id === doc.id) {
      if (c.type === "DELETE") {
        this.app.toast(`"${doc.name}" se borró desde otro equipo. Lo que ves no está guardado.`, true);
        this.app.setSource({});
        this.detach();
      } else if (typeof c.row.version === "number" && c.row.version > doc.version) {
        void this.pullRemote();
      }
      if (c.row.name && c.row.name !== doc.name) {
        doc.name = c.row.name;
        this.app.fileName = c.row.name;
        this.app.afterFileChange();
      }
    }
    clearTimeout(this.renderTimer);
    this.renderTimer = window.setTimeout(() => this.rerender(), 150);
  }

  /** Trae los cambios hechos en otro equipo sobre el diagrama abierto. */
  private async pullRemote(): Promise<void> {
    if (this.saving) return; // el guardado en curso detecta el conflicto y combina
    const doc = this.app.cloudFile;
    if (!doc || !this.backend) return;
    if (this.app.sceneJson() !== this.lastSaved) {
      await this.saveNow();
      return;
    }
    try {
      const remote = await this.backend.readDiagram(doc.id);
      if (this.app.cloudFile !== doc || remote.version <= doc.version) return;
      const scene = parseExcalidraw(JSON.stringify(remote.content));
      this.app.applyRemoteScene(scene.elements, scene.files, scene.viewBackgroundColor);
      doc.version = remote.version;
      this.base = structuredClone(this.app.scene.elements);
      this.lastSaved = this.app.sceneJson();
      this.setStatus("saved");
      this.app.toast("Se actualizó con cambios hechos en otro equipo.");
    } catch {
      /* se reintentará con el próximo aviso o guardado */
    }
  }

  /** Al iniciar sesión (o volver a abrir la app) se sincroniza el diagrama abierto. */
  private async resyncOpenDoc(): Promise<void> {
    const doc = this.app.cloudFile;
    if (!doc) return;
    if (doc.pending) await this.saveNow();
    else await this.pullRemoteIfNewer();
  }

  private async pullRemoteIfNewer(): Promise<void> {
    const doc = this.app.cloudFile;
    const meta = doc && this.diagrams.find((d) => d.id === doc.id);
    if (doc && meta && meta.version > doc.version) await this.pullRemote();
  }

  // ---------------------------------------------------------------- abrir y guardar

  private async openDiagram(id: string): Promise<void> {
    const d = this.diagrams.find((x) => x.id === id);
    if (!d || !this.backend) return;
    if (this.app.cloudFile?.id === id) return;
    if (!(await this.app.flushAll()) && !confirm("No se pudieron guardar los últimos cambios del dibujo actual. ¿Abrir el otro igual?")) return;
    try {
      const remote = await this.backend.readDiagram(id);
      const doc: CloudDoc = { id, name: d.name, version: remote.version };
      const result = this.app.loadFileText(JSON.stringify(remote.content), d.name, { cloud: doc });
      if (!result) return;
      this.base = structuredClone(this.app.scene.elements);
      this.lastSaved = this.app.sceneJson();
      this.setStatus("saved");
      this.app.afterFileChange();
      this.rerender();
    } catch (err) {
      this.app.toast((err as Error).message, true);
    }
  }

  /** La app avisa de cada cambio en el dibujo. */
  onChange(): void {
    const doc = this.app.cloudFile;
    if (!doc) return;
    if (this.app.sceneJson() !== this.lastSaved) {
      doc.pending = true;
      this.setStatus(this.user ? "saving" : "pending");
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.saveNow(), AUTOSAVE_DELAY);
  }

  /** Sube el diagrama abierto; si cambió en otro equipo, combina y vuelve a subir. */
  async saveNow(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    if (this.saving) await this.saving;
    const doc = this.app.cloudFile;
    if (!doc) return true;
    if (this.app.sceneJson() === this.lastSaved) {
      if (doc.pending) {
        doc.pending = false;
        this.app.afterFileChange();
      }
      this.setStatus("saved");
      return true;
    }
    doc.pending = true;
    if (!this.user || !this.backend || !navigator.onLine) {
      this.setStatus("pending");
      this.scheduleRetry();
      this.app.afterFileChange();
      return false;
    }
    this.setStatus("saving");
    this.saving = this.upload(doc);
    const ok = await this.saving;
    this.saving = null;
    return ok;
  }

  private async upload(doc: CloudDoc): Promise<boolean> {
    let merged = false;
    try {
      for (let attempt = 0; attempt < 4; attempt++) {
        const json = this.app.sceneJson();
        const res = await this.backend!.saveDiagram(doc.id, JSON.parse(json), doc.version);
        if (res.ok) {
          doc.version = res.version;
          doc.pending = false;
          if (this.app.cloudFile === doc) {
            this.lastSaved = json;
            this.base = parseExcalidraw(json).elements;
            if (this.app.sceneJson() !== json) {
              doc.pending = true; // se siguió dibujando mientras se subía
              this.onChange();
            }
          }
          const meta = this.diagrams.find((d) => d.id === doc.id);
          if (meta) Object.assign(meta, { version: res.version, updated_at: res.updated_at });
          this.setStatus(doc.pending ? "saving" : "saved");
          if (merged) this.app.toast("Se combinaron tus cambios con los hechos en otro equipo.");
          return true;
        }
        // Otro equipo guardó antes: combinar elemento por elemento y reintentar.
        const remote = await this.backend!.readDiagram(doc.id);
        const scene = parseExcalidraw(JSON.stringify(remote.content));
        const elements = mergeElements(this.base, this.app.scene.elements, scene.elements);
        this.app.applyRemoteScene(elements, { ...scene.files, ...this.app.files });
        this.base = scene.elements;
        doc.version = remote.version;
        merged = true;
      }
      throw new Error("Hay demasiados cambios simultáneos; se reintentará.");
    } catch (err) {
      this.setStatus(navigator.onLine ? "error" : "pending");
      if (navigator.onLine) this.app.toast(`Nube: ${(err as Error).message}`, true);
      this.scheduleRetry();
      return false;
    } finally {
      this.app.afterFileChange();
    }
  }

  private scheduleRetry(): void {
    clearTimeout(this.retryTimer);
    this.retryTimer = window.setTimeout(() => {
      if (this.app.cloudFile?.pending) void this.saveNow();
    }, RETRY_DELAY);
  }

  async saveShortcut(): Promise<void> {
    if (!this.user) {
      this.showAuth("signin");
      return;
    }
    if (await this.saveNow()) this.app.toast(`Guardado en tu cuenta: ${this.app.cloudFile?.name}`);
  }

  /** La app abrió o creó un dibujo que no es de la nube. */
  detach(): void {
    clearTimeout(this.saveTimer);
    clearTimeout(this.retryTimer);
    this.lastSaved = "";
    this.base = [];
    this.setStatus("");
    this.rerender();
  }

  private setStatus(s: Status): void {
    this.status = s;
    const labels: Record<Status, string> = {
      "": "",
      saving: "Nube: guardando…",
      saved: "Nube ✓",
      pending: "Nube: sin subir",
      error: "Nube: error al guardar",
    };
    this.statusEl.textContent = labels[s];
    this.statusEl.className = `drive-status ${s}`;
    this.statusEl.hidden = !s;
    this.statusEl.title = s === "pending" ? (this.user ? "Se subirá al volver la conexión" : "Inicia sesión para subir los cambios") : "";
  }

  // ---------------------------------------------------------------- acciones del árbol

  private async newDiagram(folderId: string | null): Promise<void> {
    const answer = prompt(`Nombre del diagrama nuevo${folderId ? ` en "${this.pathOf(folderId)}"` : ""}:`, "Sin título");
    const name = answer ? clean(answer) : "";
    if (!name) return;
    if (!(await this.app.flushAll()) && !confirm("No se pudieron guardar los últimos cambios del dibujo actual. ¿Continuar igual?")) return;
    this.app.newBlank(name);
    await this.createFromCurrent(name, folderId);
  }

  private async saveCurrentHere(folderId: string | null): Promise<void> {
    const base = clean(this.app.fileName || "Sin título") || "Sin título";
    const answer = prompt(`Guardar el dibujo actual en "${this.pathOf(folderId) || "Mi cuenta"}" con el nombre:`, this.app.cloudFile ? `${base} (copia)` : base);
    const name = answer ? clean(answer) : "";
    if (!name) return;
    await this.createFromCurrent(name, folderId);
  }

  private async createFromCurrent(name: string, folderId: string | null): Promise<void> {
    try {
      const json = this.app.sceneJson();
      const d = await this.backend!.createDiagram(name, folderId, JSON.parse(json));
      if (!this.diagrams.some((x) => x.id === d.id)) this.diagrams.push(d);
      const doc: CloudDoc = { id: d.id, name: d.name, version: d.version };
      this.app.setSource({ cloud: doc });
      this.app.fileName = d.name;
      this.lastSaved = json;
      this.base = structuredClone(this.app.scene.elements);
      if (folderId) this.setOpen(folderId, true);
      this.setStatus("saved");
      this.app.afterFileChange();
      this.app.toast(`Guardado en tu cuenta: ${this.pathOf(folderId) ? `${this.pathOf(folderId)} / ` : ""}${d.name}`);
      this.rerender();
    } catch (err) {
      this.app.toast((err as Error).message, true);
    }
  }

  private async newFolder(parentId: string | null): Promise<void> {
    const answer = prompt(`Nombre de la carpeta nueva${parentId ? ` dentro de "${this.pathOf(parentId)}"` : ""}:`, "Nueva carpeta");
    const name = answer?.trim().slice(0, 200);
    if (!name) return;
    const f = await this.backend!.createFolder(name, parentId);
    if (!this.folders.some((x) => x.id === f.id)) this.folders.push(f);
    if (parentId) this.setOpen(parentId, true);
    this.rerender();
  }

  private async rename(kind: "f" | "d", id: string): Promise<void> {
    const item = kind === "f" ? this.folder(id) : this.diagrams.find((d) => d.id === id);
    if (!item) return;
    const answer = prompt("Nombre nuevo:", item.name);
    const name = answer ? (kind === "d" ? clean(answer) : answer.trim().slice(0, 200)) : "";
    if (!name || name === item.name) return;
    if (kind === "f") await this.backend!.updateFolder(id, { name });
    else await this.backend!.updateDiagram(id, { name });
    item.name = name;
    if (kind === "d" && this.app.cloudFile?.id === id) {
      this.app.cloudFile.name = name;
      this.app.fileName = name;
      this.app.afterFileChange();
    }
    this.rerender();
  }

  private async trash(kind: "f" | "d", id: string): Promise<void> {
    const now = new Date().toISOString();
    if (kind === "f") {
      const f = this.folder(id);
      if (!f || !confirm(`¿Mover la carpeta "${f.name}" y todo su contenido a la papelera? Se puede restaurar.`)) return;
      await this.backend!.updateFolder(id, { deleted_at: now });
      f.deleted_at = now;
    } else {
      const d = this.diagrams.find((x) => x.id === id);
      if (!d) return;
      await this.backend!.updateDiagram(id, { deleted_at: now });
      d.deleted_at = now;
      this.app.toast(`"${d.name}" se movió a la papelera.`);
    }
    // Si el diagrama abierto quedó en la papelera, se sigue viendo pero ya no se guarda solo.
    const doc = this.app.cloudFile;
    const meta = doc && this.diagrams.find((x) => x.id === doc.id);
    if (doc && meta && (meta.deleted_at || this.inTrashedFolder(meta.folder_id))) {
      await this.saveNow();
      this.app.setSource({});
      this.detach();
    }
    this.rerender();
  }

  private inTrashedFolder(folderId: string | null): boolean {
    let f = this.folder(folderId);
    while (f) {
      if (f.deleted_at) return true;
      f = this.folder(f.parent_id);
    }
    return false;
  }

  private async restore(kind: "f" | "d", id: string): Promise<void> {
    if (kind === "f") {
      await this.backend!.updateFolder(id, { deleted_at: null });
      const f = this.folder(id);
      if (f) f.deleted_at = null;
    } else {
      const d = this.diagrams.find((x) => x.id === id);
      // Si su carpeta sigue en la papelera, vuelve a la carpeta principal.
      const patch: { deleted_at: null; folder_id?: null } = { deleted_at: null };
      if (d && this.inTrashedFolder(d.folder_id)) patch.folder_id = null;
      await this.backend!.updateDiagram(id, patch);
      if (d) Object.assign(d, patch);
    }
    this.rerender();
  }

  private async purge(kind: "f" | "d", id: string): Promise<void> {
    if (kind === "f") {
      const f = this.folder(id);
      if (!f) return;
      const count = this.diagrams.filter((d) => d.folder_id === id || this.isInside(d.folder_id, id)).length;
      if (!confirm(`¿Borrar para siempre la carpeta "${f.name}"${count ? ` y sus ${count} diagramas` : ""}? No se puede deshacer.`)) return;
      await this.backend!.purgeFolder(id);
      const gone = new Set(this.folders.filter((x) => x.id === id || this.isInside(x.id, id)).map((x) => x.id));
      this.folders = this.folders.filter((x) => !gone.has(x.id));
      this.diagrams = this.diagrams.filter((d) => !d.folder_id || !gone.has(d.folder_id));
    } else {
      const d = this.diagrams.find((x) => x.id === id);
      if (!d || !confirm(`¿Borrar para siempre "${d.name}"? No se puede deshacer.`)) return;
      await this.backend!.purgeDiagram(id);
      this.diagrams = this.diagrams.filter((x) => x.id !== id);
    }
    this.rerender();
  }

  private async emptyTrash(): Promise<void> {
    const folders = this.folders.filter((f) => f.deleted_at && !this.inTrashedFolder(f.parent_id));
    const diagrams = this.diagrams.filter((d) => d.deleted_at && !this.inTrashedFolder(d.folder_id));
    if (!folders.length && !diagrams.length) return;
    if (!confirm(`¿Vaciar la papelera? Se borran para siempre ${folders.length} carpetas y ${diagrams.length} diagramas (más lo que haya dentro de esas carpetas). No se puede deshacer.`)) return;
    for (const d of diagrams) await this.backend!.purgeDiagram(d.id);
    for (const f of folders) await this.backend!.purgeFolder(f.id);
    await this.refresh();
  }

  private async downloadDiagram(id: string): Promise<void> {
    const d = this.diagrams.find((x) => x.id === id);
    if (!d) return;
    const text =
      this.app.cloudFile?.id === id ? this.app.sceneJson() : JSON.stringify((await this.backend!.readDiagram(id)).content, null, 2);
    download(text, `${d.name}.excalidraw`);
  }

  private async move(kind: "f" | "d", id: string, target: string | null): Promise<void> {
    if (kind === "f") {
      const f = this.folder(id);
      if (!f || f.parent_id === target) return;
      if (target === id || this.isInside(target, id)) {
        this.app.toast("No se puede mover una carpeta dentro de sí misma.", true);
        return;
      }
      await this.backend!.updateFolder(id, { parent_id: target });
      f.parent_id = target;
    } else {
      const d = this.diagrams.find((x) => x.id === id);
      if (!d || d.folder_id === target) return;
      await this.backend!.updateDiagram(id, { folder_id: target });
      d.folder_id = target;
    }
    if (target) this.setOpen(target, true);
    this.rerender();
  }

  private setOpen(id: string, open: boolean): void {
    if (open) this.openFolders.add(id);
    else this.openFolders.delete(id);
    try {
      localStorage.setItem(OPEN_KEY, JSON.stringify([...this.openFolders]));
    } catch {
      /* ignorado */
    }
  }

  // ---------------------------------------------------------------- dibujo del árbol

  /** HTML de la pestaña "Mi cuenta" dentro de la biblioteca. */
  renderBody(): string {
    if (!this.backend) {
      return `<p class="muted">La nube no está configurada en esta versión (faltan las variables de Supabase al compilar). Ver README → <i>Nube</i>.</p>`;
    }
    if (!this.user) {
      return `<p>Con una cuenta tus diagramas quedan en la nube, organizados en carpetas, y los ves y editas desde cualquier equipo.</p>
        <button class="primary" data-c="auth">Iniciar sesión o crear cuenta</button>`;
    }
    const pendingTrash = this.folders.filter((f) => f.deleted_at && !this.inTrashedFolder(f.parent_id)).length +
      this.diagrams.filter((d) => d.deleted_at && !this.inTrashedFolder(d.folder_id)).length;
    return `<div class="account"><span title="${esc(this.user.email)}">☁ ${esc(this.user.email)}</span><a href="#" data-c="signout">Salir</a></div>
      <div class="lib-root" data-drop="">
        <span>Mi cuenta</span>
        <span class="lib-tools">
          <button data-c="new-file" data-id="" title="Diagrama nuevo">+ Dibujo</button>
          <button data-c="new-dir" data-id="" title="Carpeta nueva">+ Carpeta</button>
          <button data-c="save-here" data-id="" title="Guardar el dibujo actual en tu cuenta">⤒</button>
          <button data-c="refresh" title="Actualizar">⟳</button>
        </span>
      </div>
      <ul class="lib-tree" data-drop="">${this.loading && !this.loaded ? `<li class="muted lib-msg">Cargando…</li>` : this.renderLevel(null)}</ul>
      <div class="lib-trash">
        <button class="lib-dir" data-c="toggle-trash"><span class="lib-caret">${this.showTrash ? "▾" : "▸"}</span><span class="lib-icon">🗑</span><span class="lib-name">Papelera (${pendingTrash})</span></button>
        ${this.showTrash ? this.renderTrash() : ""}
      </div>`;
  }

  private renderLevel(parentId: string | null): string {
    const folders = this.folders.filter((f) => f.parent_id === parentId && !f.deleted_at).sort((a, b) => collator.compare(a.name, b.name));
    const diagrams = this.diagrams.filter((d) => d.folder_id === parentId && !d.deleted_at).sort((a, b) => collator.compare(a.name, b.name));
    if (!folders.length && !diagrams.length) {
      return `<li class="muted lib-msg">${parentId ? "Vacía" : "Todavía no hay diagramas. Crea uno con + Dibujo o guarda el actual con ⤒."}</li>`;
    }
    const current = this.app.cloudFile?.id;
    const rows = folders.map((f) => {
      const open = this.openFolders.has(f.id);
      return `<li><div class="lib-dir-row" draggable="true" data-drag="f:${f.id}" data-drop="${f.id}">
          <button class="lib-dir" data-cdir="${f.id}" title="${esc(this.pathOf(f.id))}"><span class="lib-caret">${open ? "▾" : "▸"}</span><span class="lib-icon">📁</span><span class="lib-name">${esc(f.name)}</span></button>
          <span class="lib-row-tools">
            <button data-c="new-file" data-id="${f.id}" title="Diagrama nuevo aquí">+📄</button>
            <button data-c="new-dir" data-id="${f.id}" title="Subcarpeta nueva aquí">+📁</button>
            <button data-c="save-here" data-id="${f.id}" title="Guardar el dibujo actual aquí">⤒</button>
            <button data-c="rename-f" data-id="${f.id}" title="Renombrar">✎</button>
            <button data-c="trash-f" data-id="${f.id}" title="Mover a la papelera">🗑</button>
          </span></div>
        ${open ? `<ul>${this.renderLevel(f.id)}</ul>` : ""}</li>`;
    });
    rows.push(
      ...diagrams.map(
        (d) => `<li><div class="lib-dir-row" draggable="true" data-drag="d:${d.id}">
          <button class="lib-file${d.id === current ? " current" : ""}" data-cfile="${d.id}" title="${esc(d.name)} · ${esc(new Date(d.updated_at).toLocaleString("es", { dateStyle: "short", timeStyle: "short" }))}"><span class="lib-icon">📄</span><span class="lib-name">${esc(d.name)}</span></button>
          <span class="lib-row-tools">
            <button data-c="rename-d" data-id="${d.id}" title="Renombrar">✎</button>
            <button data-c="download" data-id="${d.id}" title="Descargar .excalidraw">⬇</button>
            <button data-c="trash-d" data-id="${d.id}" title="Mover a la papelera">🗑</button>
          </span></div></li>`,
      ),
    );
    return rows.join("");
  }

  private renderTrash(): string {
    const folders = this.folders.filter((f) => f.deleted_at && !this.inTrashedFolder(f.parent_id));
    const diagrams = this.diagrams.filter((d) => d.deleted_at && !this.inTrashedFolder(d.folder_id));
    if (!folders.length && !diagrams.length) return `<ul><li class="muted lib-msg">Vacía</li></ul>`;
    const row = (kind: "f" | "d", id: string, icon: string, name: string) =>
      `<li><div class="lib-dir-row"><span class="lib-file lib-trashed"><span class="lib-icon">${icon}</span><span class="lib-name">${esc(name)}</span></span>
        <span class="lib-row-tools lib-always"><button data-c="restore-${kind}" data-id="${id}" title="Restaurar">↺</button><button data-c="purge-${kind}" data-id="${id}" title="Borrar para siempre">✕</button></span></div></li>`;
    return `<ul>${folders.map((f) => row("f", f.id, "📁", f.name)).join("")}${diagrams.map((d) => row("d", d.id, "📄", d.name)).join("")}
      <li><button class="lib-empty-trash" data-c="empty-trash">Vaciar papelera</button></li></ul>`;
  }

  /** Conecta los botones y el arrastrar y soltar del árbol. */
  bind(root: HTMLElement): void {
    root.querySelectorAll<HTMLElement>("[data-c]").forEach((el) => {
      el.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.action(el.dataset.c!, el.dataset.id || null);
      };
    });
    root.querySelectorAll<HTMLButtonElement>("[data-cdir]").forEach((b) => {
      b.onclick = () => {
        const id = b.dataset.cdir!;
        this.setOpen(id, !this.openFolders.has(id));
        this.rerender();
      };
    });
    root.querySelectorAll<HTMLButtonElement>("[data-cfile]").forEach((b) => {
      b.onclick = () => void this.openDiagram(b.dataset.cfile!);
    });
    root.querySelectorAll<HTMLElement>("[data-drag]").forEach((el) => {
      el.ondragstart = (e) => {
        e.dataTransfer?.setData("text/x-lm-cloud", el.dataset.drag!);
        e.dataTransfer!.effectAllowed = "move";
        e.stopPropagation();
      };
    });
    root.querySelectorAll<HTMLElement>("[data-drop]").forEach((el) => {
      el.ondragover = (e) => {
        if (!e.dataTransfer?.types.includes("text/x-lm-cloud")) return;
        e.preventDefault();
        e.stopPropagation();
        el.classList.add("drop-target");
      };
      el.ondragleave = () => el.classList.remove("drop-target");
      el.ondrop = (e) => {
        e.preventDefault();
        e.stopPropagation();
        el.classList.remove("drop-target");
        const data = e.dataTransfer?.getData("text/x-lm-cloud") ?? "";
        const [kind, id] = data.split(":");
        if ((kind === "f" || kind === "d") && id) void this.run(() => this.move(kind, id, el.dataset.drop || null));
      };
    });
  }

  private async run(fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
    } catch (err) {
      this.app.toast((err as Error).message, true);
      await this.refresh();
    }
  }

  private async action(name: string, id: string | null): Promise<void> {
    const map: Record<string, () => Promise<void> | void> = {
      auth: () => this.showAuth("signin"),
      signout: async () => {
        if (!(await this.saveNow()) && !confirm("Hay cambios sin subir a la nube. ¿Salir igual?")) return;
        await this.backend!.signOut();
        await this.setUser(null);
      },
      refresh: () => this.refresh(),
      "new-file": () => this.newDiagram(id),
      "new-dir": () => this.newFolder(id),
      "save-here": () => this.saveCurrentHere(id),
      "rename-f": () => this.rename("f", id!),
      "rename-d": () => this.rename("d", id!),
      "trash-f": () => this.trash("f", id!),
      "trash-d": () => this.trash("d", id!),
      "restore-f": () => this.restore("f", id!),
      "restore-d": () => this.restore("d", id!),
      "purge-f": () => this.purge("f", id!),
      "purge-d": () => this.purge("d", id!),
      "empty-trash": () => this.emptyTrash(),
      download: () => this.downloadDiagram(id!),
      "toggle-trash": () => {
        this.showTrash = !this.showTrash;
        this.rerender();
      },
    };
    const fn = map[name];
    if (fn) await this.run(async () => void (await fn()));
  }

  // ---------------------------------------------------------------- cuenta

  showAuth(mode: "signin" | "reset"): void {
    if (!this.backend) return;
    this.modal?.remove();
    const m = document.createElement("div");
    m.className = "modal";
    m.id = "auth-modal";
    m.innerHTML =
      mode === "reset"
        ? `<div class="modal-box auth-box">
            <h2>Contraseña nueva</h2>
            <label class="field">Contraseña nueva<input type="password" id="auth-pass" autocomplete="new-password" minlength="6"></label>
            <div class="row-buttons"><button class="primary" data-a="update">Guardar contraseña</button><button data-a="close">Cancelar</button></div>
            <p class="auth-msg"></p></div>`
        : `<div class="modal-box auth-box">
            <h2>Tu cuenta de LM Diagram</h2>
            <p class="muted">Tus diagramas quedan en la nube y los ves desde cualquier equipo.</p>
            <label class="field">Email<input type="email" id="auth-email" autocomplete="email"></label>
            <label class="field">Contraseña<input type="password" id="auth-pass" autocomplete="current-password" minlength="6"></label>
            <div class="row-buttons"><button class="primary" data-a="signin">Iniciar sesión</button><button data-a="signup">Crear cuenta</button></div>
            <p class="small"><a href="#" data-a="forgot">¿Olvidaste tu contraseña?</a> · <a href="#" data-a="close">Cancelar</a></p>
            <p class="auth-msg"></p></div>`;
    document.body.appendChild(m);
    this.modal = m;
    const email = m.querySelector<HTMLInputElement>("#auth-email");
    const pass = m.querySelector<HTMLInputElement>("#auth-pass")!;
    const msg = m.querySelector<HTMLElement>(".auth-msg")!;
    const say = (text: string, error = false) => {
      msg.textContent = text;
      msg.classList.toggle("warn", error);
    };
    const close = () => {
      m.remove();
      this.modal = null;
    };
    (email ?? pass).focus();
    m.onclick = (e) => {
      if (e.target === m) close();
    };
    m.onkeydown = (e) => {
      e.stopPropagation(); // que los atajos de dibujo no se activen al escribir
      if (e.key === "Escape") close();
      if (e.key === "Enter") m.querySelector<HTMLButtonElement>(".primary")?.click();
    };
    m.querySelectorAll<HTMLElement>("[data-a]").forEach((el) => {
      el.onclick = async (e) => {
        e.preventDefault();
        const a = el.dataset.a;
        if (a === "close") return close();
        const mail = email?.value.trim() ?? "";
        try {
          if (a === "forgot") {
            if (!mail) return say("Escribe tu email y vuelve a pulsar.", true);
            await this.backend!.resetPassword(mail);
            return say("Te enviamos un email con un enlace para elegir una contraseña nueva.");
          }
          if (a === "update") {
            await this.backend!.updatePassword(pass.value);
            close();
            this.app.toast("Contraseña cambiada.");
            return;
          }
          if (!mail || !pass.value) return say("Completa email y contraseña.", true);
          say(a === "signup" ? "Creando la cuenta…" : "Entrando…");
          if (a === "signup") {
            const confirmEmail = await this.backend!.signUp(mail, pass.value);
            if (confirmEmail) return say("¡Listo! Te enviamos un email para confirmar la cuenta. Ábrelo y después entra aquí.");
          } else {
            await this.backend!.signIn(mail, pass.value);
          }
          close();
          const user = await this.backend!.currentUser();
          if (user?.id !== this.user?.id) await this.setUser(user);
          this.app.toast(`Sesión iniciada: ${this.user?.email}`);
        } catch (err) {
          say((err as Error).message, true);
        }
      };
    });
  }
}
