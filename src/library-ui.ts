// Biblioteca: abrir una carpeta de la PC, ver su árbol de carpetas y
// subcarpetas con los .excalidraw, abrir cualquiera con un clic y guardar
// automáticamente en el mismo archivo. Usa la API de acceso a archivos de
// Chrome/Edge (no existe en Firefox, Safari ni en celulares).

import type { ImportResult } from "./excalidraw";
import type { CloudUi } from "./cloud-ui";

/** Dibujo abierto desde la carpeta local. */
export interface LocalDoc {
  /** Ruta relativa a la carpeta raíz, separada por "/" (incluye el nombre del archivo). */
  path: string;
  name: string;
  /** Hay cambios todavía no escritos en el archivo. */
  pending?: boolean;
}

/** Lo que la biblioteca necesita de la app. */
export interface LibraryHost {
  fileName: string;
  localFile: LocalDoc | null;
  sceneJson(): string;
  loadFileText(text: string, name: string, source?: { local?: LocalDoc }): ImportResult | null;
  newBlank(name: string): void;
  afterFileChange(): void;
  toast(msg: string, error?: boolean): void;
}

interface TreeNode {
  kind: "dir" | "file";
  name: string;
  path: string;
  handle: FileSystemDirectoryHandle | FileSystemFileHandle;
  children?: TreeNode[];
  open?: boolean;
  loading?: boolean;
}

type Status = "" | "saving" | "saved" | "pending" | "error";

const AUTOSAVE_DELAY = 800;
const SKIP_DIRS = new Set(["node_modules", "$RECYCLE.BIN", "System Volume Information"]);
const EMPTY_SCENE = JSON.stringify(
  { type: "excalidraw", version: 2, source: "lm-diagram", elements: [], appState: { viewBackgroundColor: "#ffffff" }, files: {} },
  null,
  2,
);

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function cleanName(name: string): string {
  return name.trim().replace(/[\\/:*?"<>|]+/g, "-");
}

// ---------------------------------------------------------------- IndexedDB (para recordar la carpeta)

function idb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open("lm-diagram", 1);
    req.onupgradeneeded = () => req.result.createObjectStore("handles");
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function idbGet<T>(key: string): Promise<T | undefined> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const req = db.transaction("handles").objectStore("handles").get(key);
    req.onsuccess = () => resolve(req.result as T | undefined);
    req.onerror = () => reject(req.error);
  });
}

async function idbSet(key: string, value: unknown): Promise<void> {
  const db = await idb();
  return new Promise((resolve, reject) => {
    const tx = db.transaction("handles", "readwrite");
    if (value === undefined) tx.objectStore("handles").delete(key);
    else tx.objectStore("handles").put(value, key);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
}

/* eslint-disable @typescript-eslint/no-explicit-any */
async function permission(handle: FileSystemHandle, request: boolean): Promise<PermissionState> {
  const h = handle as any;
  const opts = { mode: "readwrite" };
  let state: PermissionState = (await h.queryPermission?.(opts)) ?? "granted";
  if (state !== "granted" && request) state = (await h.requestPermission?.(opts)) ?? "denied";
  return state;
}

export class LibraryUi {
  private root: FileSystemDirectoryHandle | null = null;
  private tree: TreeNode | null = null;
  private granted = false;
  private status: Status = "";
  private fileHandle: FileSystemFileHandle | null = null;
  private lastSaved = "";
  private lastModified = 0;
  private saveTimer = 0;
  private saving: Promise<boolean> | null = null;
  private drawer = $<HTMLElement>("#library");
  /** Pestaña visible: la nube ("Mi cuenta") o una carpeta de la PC. */
  tab: "cloud" | "local" = "local";
  private cloud: CloudUi | null = null;

  /** Conecta la pestaña "Mi cuenta". */
  setCloud(cloud: CloudUi): void {
    this.cloud = cloud;
    cloud.rerender = () => this.render();
    cloud.openLibrary = () => {
      this.tab = "cloud";
      this.open();
    };
    try {
      const saved = localStorage.getItem("lm-diagram:biblioteca-tab");
      this.tab = saved === "local" || saved === "cloud" ? saved : cloud.configured ? "cloud" : "local";
    } catch {
      this.tab = cloud.configured ? "cloud" : "local";
    }
  }
  private statusEl = $<HTMLElement>("#local-status");

  constructor(private app: LibraryHost) {}

  get supported(): boolean {
    return "showDirectoryPicker" in window;
  }

  async init(): Promise<void> {
    $("#library-btn").onclick = () => this.toggle();
    this.statusEl.onclick = () => this.open();
    window.addEventListener("beforeunload", (e) => {
      if (this.app.localFile?.pending) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    const doc = this.app.localFile;
    if (doc) {
      if (!doc.pending) this.lastSaved = this.app.sceneJson();
      this.setStatus(doc.pending ? "pending" : "saved");
    }
    if (!this.supported) return;
    try {
      this.root = (await idbGet<FileSystemDirectoryHandle>("carpeta")) ?? null;
    } catch {
      this.root = null;
    }
    if (this.root) {
      this.granted = (await permission(this.root, false)) === "granted";
      if (this.granted) await this.loadRoot();
    }
    this.render();
  }

  // ---------------------------------------------------------------- panel

  toggle(): void {
    if (this.drawer.hidden) this.open();
    else this.close();
  }

  open(): void {
    this.drawer.hidden = false;
    document.body.classList.add("library-open");
    this.render();
  }

  close(): void {
    this.drawer.hidden = true;
    document.body.classList.remove("library-open");
  }

  render(): void {
    if (this.drawer.hidden) return;
    const tabs = this.cloud?.configured
      ? `<nav class="lib-tabs"><button data-tab="cloud" class="${this.tab === "cloud" ? "active" : ""}">☁ Mi cuenta</button><button data-tab="local" class="${this.tab === "local" ? "active" : ""}">💻 Carpeta de la PC</button></nav>`
      : "";
    const head = `<header><h3>Biblioteca</h3><button class="icon-btn" data-l="close" title="Cerrar">✕</button></header>${tabs}`;
    if (this.cloud?.configured && this.tab === "cloud") {
      this.drawer.innerHTML = head + this.cloud.renderBody();
      this.bind();
      this.cloud.bind(this.drawer);
      return;
    }
    let body: string;
    if (!this.supported) {
      body = `<p class="muted">Trabajar con carpetas de la PC necesita <b>Chrome</b> o <b>Edge</b> de escritorio. En este navegador puedes abrir y descargar archivos sueltos desde el menú ☰.</p>`;
    } else if (!this.root) {
      body = `<p>Abre una carpeta de tu PC para ver sus carpetas, subcarpetas y dibujos <code>.excalidraw</code>. Los cambios se guardan solos en cada archivo; no se sube nada.</p>
        <button class="primary" data-l="pick">📂 Abrir carpeta de la PC</button>`;
    } else if (!this.granted) {
      const pending = this.app.localFile?.pending;
      body = `${pending ? `<p class="warn">Hay cambios de "${esc(this.app.localFile!.name)}" sin guardar en el archivo.</p>` : ""}
        <p>El navegador necesita tu permiso otra vez para usar la carpeta <b>${esc(this.root.name)}</b>.</p>
        <button class="primary" data-l="reconnect">Permitir acceso a "${esc(this.root.name)}"</button>
        <p class="small"><a href="#" data-l="pick">Elegir otra carpeta</a> · <a href="#" data-l="forget">Olvidar carpeta</a></p>`;
    } else {
      body = `<div class="lib-root"><span title="${esc(this.root.name)}">💻 ${esc(this.root.name)}</span>
          <span class="lib-tools">
            <button data-l="new-file" data-path="" title="Dibujo nuevo en la carpeta principal">+ Dibujo</button>
            <button data-l="new-dir" data-path="" title="Carpeta nueva">+ Carpeta</button>
            <button data-l="refresh" title="Actualizar">⟳</button>
          </span></div>
        <ul class="lib-tree">${this.tree ? this.renderChildren(this.tree) : ""}</ul>
        <p class="small"><a href="#" data-l="pick">Cambiar carpeta</a> · <a href="#" data-l="forget">Cerrar carpeta</a></p>`;
    }
    this.drawer.innerHTML = head + body;
    this.bind();
  }

  private renderChildren(node: TreeNode): string {
    if (node.loading && !node.children) return `<li class="muted lib-msg">Cargando…</li>`;
    const children = node.children ?? [];
    if (!children.length) return `<li class="muted lib-msg">${node === this.tree ? "No hay dibujos .excalidraw ni carpetas." : "Vacía"}</li>`;
    const current = this.app.localFile?.path;
    return children
      .map((c) => {
        if (c.kind === "file") {
          return `<li><button class="lib-file${c.path === current ? " current" : ""}" data-file="${esc(c.path)}" title="${esc(c.path)}">
            <span class="lib-icon">📄</span><span class="lib-name">${esc(c.name.replace(/\.excalidraw$/i, ""))}</span></button></li>`;
        }
        return `<li><div class="lib-dir-row">
            <button class="lib-dir" data-dir="${esc(c.path)}" title="${esc(c.path)}"><span class="lib-caret">${c.open ? "▾" : "▸"}</span><span class="lib-icon">📁</span><span class="lib-name">${esc(c.name)}</span></button>
            <span class="lib-row-tools">
              <button data-l="new-file" data-path="${esc(c.path)}" title="Dibujo nuevo aquí">+📄</button>
              <button data-l="new-dir" data-path="${esc(c.path)}" title="Subcarpeta nueva aquí">+📁</button>
            </span></div>
          ${c.open ? `<ul>${this.renderChildren(c)}</ul>` : ""}</li>`;
      })
      .join("");
  }

  private bind(): void {
    this.drawer.querySelectorAll<HTMLButtonElement>("[data-tab]").forEach((b) => {
      b.onclick = () => {
        this.tab = b.dataset.tab as "cloud" | "local";
        try {
          localStorage.setItem("lm-diagram:biblioteca-tab", this.tab);
        } catch {
          /* ignorado */
        }
        this.render();
      };
    });
    this.drawer.querySelectorAll<HTMLElement>("[data-l]").forEach((el) => {
      el.onclick = (e) => {
        e.preventDefault();
        e.stopPropagation();
        void this.action(el.dataset.l!, el.dataset.path ?? "");
      };
    });
    this.drawer.querySelectorAll<HTMLButtonElement>("[data-dir]").forEach((b) => {
      b.onclick = () => void this.toggleDir(b.dataset.dir!);
    });
    this.drawer.querySelectorAll<HTMLButtonElement>("[data-file]").forEach((b) => {
      b.onclick = () => void this.openFile(b.dataset.file!);
    });
  }

  private async action(name: string, path: string): Promise<void> {
    try {
      switch (name) {
        case "close":
          return this.close();
        case "pick":
          return await this.pickFolder();
        case "reconnect":
          return await this.reconnect();
        case "forget":
          if (!(await this.flushOrConfirm())) return;
          this.root = null;
          this.tree = null;
          this.granted = false;
          await idbSet("carpeta", undefined);
          if (this.app.localFile) {
            this.app.localFile = null;
            this.fileHandle = null;
            this.setStatus("");
            this.app.afterFileChange();
          }
          return this.render();
        case "refresh":
          await this.loadRoot();
          return this.render();
        case "new-file":
          return await this.newFile(path);
        case "new-dir":
          return await this.newDir(path);
      }
    } catch (err) {
      if ((err as Error).name !== "AbortError") this.app.toast(`Carpeta local: ${(err as Error).message ?? err}`, true);
    }
  }

  // ---------------------------------------------------------------- carpeta y árbol

  private async pickFolder(): Promise<void> {
    const handle: FileSystemDirectoryHandle = await (window as any).showDirectoryPicker({ id: "lm-diagram", mode: "readwrite" });
    if (!(await this.flushOrConfirm())) return;
    this.root = handle;
    this.granted = (await permission(handle, true)) === "granted";
    await idbSet("carpeta", handle);
    if (this.app.localFile) {
      this.app.localFile = null;
      this.fileHandle = null;
      this.setStatus("");
      this.app.afterFileChange();
    }
    await this.loadRoot();
    this.render();
  }

  private async reconnect(): Promise<void> {
    if (!this.root) return;
    this.granted = (await permission(this.root, true)) === "granted";
    if (!this.granted) {
      this.app.toast("Sin permiso no se puede usar la carpeta.", true);
      return this.render();
    }
    await this.loadRoot();
    // Si el dibujo abierto venía de esta carpeta, se vuelve a enlazar y se guardan los cambios pendientes.
    const doc = this.app.localFile;
    if (doc) {
      this.fileHandle = await this.resolveFile(doc.path).catch(() => null);
      if (!this.fileHandle) {
        this.app.toast(`No se encontró "${doc.path}" en la carpeta.`, true);
        this.app.localFile = null;
        this.setStatus("");
        this.app.afterFileChange();
      } else {
        this.lastModified = (await this.fileHandle.getFile()).lastModified;
        if (doc.pending) await this.saveNow();
      }
    }
    this.render();
  }

  private async loadRoot(): Promise<void> {
    if (!this.root) return;
    const openPaths = new Set<string>();
    const collect = (n: TreeNode | null) => n?.children?.forEach((c) => c.open && (openPaths.add(c.path), collect(c)));
    collect(this.tree);
    this.tree = { kind: "dir", name: this.root.name, path: "", handle: this.root, open: true };
    await this.loadDir(this.tree);
    // Mantener abiertas las carpetas que estaban abiertas.
    const reopen = async (n: TreeNode) => {
      for (const c of n.children ?? []) {
        if (c.kind === "dir" && openPaths.has(c.path)) {
          c.open = true;
          await this.loadDir(c);
          await reopen(c);
        }
      }
    };
    await reopen(this.tree);
  }

  private async loadDir(node: TreeNode): Promise<void> {
    node.loading = true;
    const dir = node.handle as FileSystemDirectoryHandle;
    const children: TreeNode[] = [];
    for await (const entry of (dir as any).values() as AsyncIterable<FileSystemHandle>) {
      const path = node.path ? `${node.path}/${entry.name}` : entry.name;
      if (entry.kind === "directory") {
        if (entry.name.startsWith(".") || SKIP_DIRS.has(entry.name)) continue;
        children.push({ kind: "dir", name: entry.name, path, handle: entry as FileSystemDirectoryHandle });
      } else if (/\.excalidraw$/i.test(entry.name)) {
        children.push({ kind: "file", name: entry.name, path, handle: entry as FileSystemFileHandle });
      }
    }
    const collator = new Intl.Collator("es", { numeric: true, sensitivity: "base" });
    children.sort((a, b) => (a.kind !== b.kind ? (a.kind === "dir" ? -1 : 1) : collator.compare(a.name, b.name)));
    node.children = children;
    node.loading = false;
  }

  private find(path: string): TreeNode | null {
    if (!this.tree) return null;
    if (!path) return this.tree;
    const walk = (n: TreeNode): TreeNode | null => {
      for (const c of n.children ?? []) {
        if (c.path === path) return c;
        if (c.kind === "dir" && path.startsWith(`${c.path}/`)) return walk(c);
      }
      return null;
    };
    return walk(this.tree);
  }

  private async resolveFile(path: string): Promise<FileSystemFileHandle> {
    const parts = path.split("/");
    let dir = this.root!;
    for (const part of parts.slice(0, -1)) dir = await dir.getDirectoryHandle(part);
    return dir.getFileHandle(parts[parts.length - 1]);
  }

  private async toggleDir(path: string): Promise<void> {
    const node = this.find(path);
    if (!node) return;
    node.open = !node.open;
    if (node.open && !node.children) {
      this.render();
      await this.loadDir(node);
    }
    this.render();
  }

  private async newDir(parentPath: string): Promise<void> {
    const parent = this.find(parentPath);
    if (!parent) return;
    const answer = prompt(`Nombre de la carpeta nueva${parentPath ? ` dentro de "${parentPath}"` : ""}:`, "Nueva carpeta");
    const name = answer ? cleanName(answer) : "";
    if (!name) return;
    await (parent.handle as FileSystemDirectoryHandle).getDirectoryHandle(name, { create: true });
    parent.open = true;
    await this.loadDir(parent);
    this.render();
  }

  private async newFile(parentPath: string): Promise<void> {
    const parent = this.find(parentPath);
    if (!parent) return;
    const answer = prompt(`Nombre del dibujo nuevo${parentPath ? ` en "${parentPath}"` : ""}:`, "Sin título");
    let name = answer ? cleanName(answer) : "";
    if (!name) return;
    if (!/\.excalidraw$/i.test(name)) name += ".excalidraw";
    const dir = parent.handle as FileSystemDirectoryHandle;
    const exists = await dir.getFileHandle(name).then(
      () => true,
      () => false,
    );
    if (exists) {
      this.app.toast(`Ya existe "${name}" en esa carpeta.`, true);
      return;
    }
    if (!(await this.flushOrConfirm())) return;
    const handle = await dir.getFileHandle(name, { create: true });
    await this.write(handle, EMPTY_SCENE);
    parent.open = true;
    await this.loadDir(parent);
    const path = parentPath ? `${parentPath}/${name}` : name;
    await this.openFile(path, true);
    this.app.toast(`Dibujo nuevo: ${path}`);
  }

  // ---------------------------------------------------------------- abrir y guardar

  private async openFile(path: string, skipFlush = false): Promise<void> {
    if (this.app.localFile?.path === path && this.fileHandle) return;
    if (!skipFlush && !(await this.flushOrConfirm())) return;
    const node = this.find(path);
    const handle = (node?.handle as FileSystemFileHandle | undefined) ?? (await this.resolveFile(path));
    const file = await handle.getFile();
    const doc: LocalDoc = { path, name: file.name };
    const result = this.app.loadFileText(await file.text(), file.name, { local: doc });
    if (!result) return;
    this.fileHandle = handle;
    this.lastModified = file.lastModified;
    this.lastSaved = this.app.sceneJson();
    this.setStatus("saved");
    this.app.afterFileChange();
    this.render();
  }

  /** La app avisa de cada cambio en el dibujo. */
  onChange(): void {
    const doc = this.app.localFile;
    if (!doc) return;
    if (this.app.sceneJson() !== this.lastSaved) {
      doc.pending = true;
      this.setStatus(this.fileHandle && this.granted ? "saving" : "pending");
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.saveNow(), AUTOSAVE_DELAY);
  }

  /** Escribe el dibujo abierto en su archivo si cambió. */
  async saveNow(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    if (this.saving) await this.saving;
    const doc = this.app.localFile;
    if (!doc) return true;
    const json = this.app.sceneJson();
    if (json === this.lastSaved) {
      if (doc.pending) {
        doc.pending = false;
        this.app.afterFileChange();
      }
      this.setStatus("saved");
      return true;
    }
    doc.pending = true;
    const handle = this.fileHandle;
    if (!handle || !this.granted) {
      this.setStatus("pending");
      this.app.afterFileChange();
      return false;
    }
    this.saving = (async () => {
      try {
        // Si el archivo cambió afuera (otro programa, otra PC sincronizada), preguntar antes de pisarlo.
        const current = await handle.getFile();
        if (current.lastModified > this.lastModified + 1000) {
          const overwrite = confirm(
            `"${doc.name}" se modificó fuera de LM Diagram. ¿Sobrescribirlo con lo que tienes en pantalla?\n\nCancelar deja el archivo como está (tus cambios siguen en pantalla).`,
          );
          if (!overwrite) {
            this.lastModified = current.lastModified;
            this.setStatus("pending");
            return false;
          }
        }
        await this.write(handle, json);
        if (this.app.localFile === doc) this.lastSaved = json;
        this.lastModified = (await handle.getFile()).lastModified;
        doc.pending = false;
        this.setStatus("saved");
        return true;
      } catch (err) {
        this.setStatus("error");
        this.app.toast(`No se pudo guardar "${doc.name}": ${(err as Error).message}`, true);
        return false;
      } finally {
        this.app.afterFileChange();
      }
    })();
    const ok = await this.saving;
    this.saving = null;
    return ok;
  }

  private async write(handle: FileSystemFileHandle, text: string): Promise<void> {
    const w = await (handle as any).createWritable();
    await w.write(new Blob([text], { type: "application/json" }));
    await w.close();
  }

  private async flushOrConfirm(): Promise<boolean> {
    if (await this.saveNow()) return true;
    return confirm(`No se pudieron guardar los últimos cambios de "${this.app.localFile?.name}". ¿Continuar igual y descartarlos?`);
  }

  /** Ctrl+S con un dibujo de la carpeta local. */
  async saveShortcut(): Promise<void> {
    if (!this.granted) {
      this.open();
      this.app.toast("Permite el acceso a la carpeta para guardar.", true);
      return;
    }
    if (await this.saveNow()) this.app.toast(`Guardado en ${this.app.localFile?.path}`);
  }

  /** La app abrió o creó un dibujo que no es de la carpeta local. */
  detach(): void {
    clearTimeout(this.saveTimer);
    this.fileHandle = null;
    this.lastSaved = "";
    this.setStatus("");
    this.render();
  }

  private setStatus(s: Status): void {
    this.status = s;
    const labels: Record<Status, string> = {
      "": "",
      saving: "PC: guardando…",
      saved: "PC ✓",
      pending: "PC: sin guardar",
      error: "PC: error al guardar",
    };
    this.statusEl.textContent = labels[s];
    this.statusEl.className = `drive-status ${s}`;
    this.statusEl.hidden = !s;
    this.statusEl.title = s === "pending" ? "Abre la biblioteca y permite el acceso a la carpeta para guardar" : "";
  }
}
