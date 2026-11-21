// Panel de Google Drive: iniciar sesión, elegir carpeta, ver todos los
// dibujos de la carpeta, cambiar de uno a otro con un clic y guardar
// automáticamente en Drive el dibujo abierto.

import { DriveClient, DriveError, type DriveFile, type DriveFolder } from "./drive";
import type { ImportResult } from "./excalidraw";

/** Dibujo abierto que vive en Drive. */
export interface DriveDoc {
  id: string;
  name: string;
  /** Tiene elementos no soportados: no se sobrescribe para no perderlos. */
  readOnly?: boolean;
  /** Hay cambios que todavía no se subieron a Drive. */
  pending?: boolean;
}

/** Lo que el panel necesita de la app. */
export interface DriveHost {
  fileName: string;
  driveFile: DriveDoc | null;
  sceneJson(): string;
  loadFileText(text: string, name: string, source?: { drive?: DriveDoc }): ImportResult | null;
  setSource(source: { drive?: DriveDoc }): void;
  newBlank(name: string): void;
  afterFileChange(): void;
  toast(msg: string, error?: boolean): void;
}

interface Settings {
  clientId: string;
  email: string;
  folder: DriveFolder | null;
}

type Status = "" | "saving" | "saved" | "pending" | "error" | "readonly";

const SETTINGS_KEY = "lm-diagram:drive";
const AUTOSAVE_DELAY = 1500;

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T;

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

function when(iso?: string): string {
  if (!iso) return "";
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? "" : d.toLocaleString("es", { dateStyle: "short", timeStyle: "short" });
}

function withExtension(name: string): string {
  const clean = name.trim().replace(/[\\/:*?"<>|]+/g, "-") || "Sin título";
  return /\.excalidraw$/i.test(clean) ? clean : `${clean}.excalidraw`;
}

export class DriveUi {
  private settings: Settings = { clientId: "", email: "", folder: null };
  private client: DriveClient | null = null;
  private files: DriveFile[] = [];
  private filter = "";
  private loading = false;
  private status: Status = "";
  private lastSaved = "";
  private saveTimer = 0;
  private saving: Promise<boolean> | null = null;
  private panel = $<HTMLElement>("#drive-panel");
  private statusEl = $<HTMLElement>("#drive-status");

  constructor(private app: DriveHost) {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (raw) this.settings = { ...this.settings, ...JSON.parse(raw) };
    } catch {
      /* sin configuración guardada */
    }
    if (this.settings.clientId) this.client = new DriveClient(this.settings.clientId, this.settings.email);
  }

  init(): void {
    $("#drive-btn").onclick = () => this.toggle();
    const doc = this.app.driveFile;
    if (doc) {
      // Dibujo de Drive restaurado del guardado local: si no quedaron cambios
      // pendientes, lo que hay en pantalla es lo último que se subió.
      if (!doc.pending) this.lastSaved = this.app.sceneJson();
      this.setStatus(doc.readOnly ? "readonly" : doc.pending ? "pending" : "saved");
    }
    window.addEventListener("beforeunload", (e) => {
      const d = this.app.driveFile;
      if (d?.pending && !d.readOnly) {
        e.preventDefault();
        e.returnValue = "";
      }
    });
    this.statusEl.onclick = () => this.open();
    this.bindFolderModal();
    this.render();
  }

  private get available(): boolean {
    return location.protocol === "http:" || location.protocol === "https:";
  }

  private get signedIn(): boolean {
    return !!this.client?.signedIn;
  }

  private saveSettings(): void {
    try {
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(this.settings));
    } catch {
      /* ignorado */
    }
  }

  // ---------------------------------------------------------------- panel

  toggle(): void {
    if (this.panel.hidden) this.open();
    else this.panel.hidden = true;
  }

  open(): void {
    this.panel.hidden = false;
    this.render();
    if (this.signedIn && this.settings.folder && !this.files.length && !this.loading) void this.refresh();
  }

  private render(): void {
    $("#drive-btn").classList.toggle("connected", this.signedIn);
    if (this.panel.hidden) return;
    const head = `<header><h3>Google Drive</h3><button class="icon-btn" data-d="close" title="Cerrar">✕</button></header>`;
    if (!this.available) {
      this.panel.innerHTML = `${head}<p class="muted">Google Drive necesita abrir la app con <b>LM Diagram.bat</b> (dirección <code>http://localhost:5178</code>), no como archivo.</p>`;
    } else if (!this.settings.clientId) {
      this.panel.innerHTML = `${head}
        <p>Para conectar tu Drive, LM Diagram necesita un <b>ID de cliente de Google</b> (gratis, se crea una sola vez). Los pasos están en el README, sección <i>Google Drive</i>.</p>
        <label class="field">ID de cliente<input id="drive-client-id" placeholder="123…apps.googleusercontent.com" spellcheck="false"></label>
        <button class="primary" data-d="save-client">Guardar</button>
        <p class="muted small">Origen autorizado a registrar: <code>${esc(location.origin)}</code></p>`;
    } else if (!this.signedIn) {
      const pending = this.app.driveFile?.pending && !this.app.driveFile.readOnly;
      this.panel.innerHTML = `${head}
        ${pending ? `<p class="warn">Hay cambios de "${esc(this.app.driveFile!.name)}" sin subir. Inicia sesión para guardarlos.</p>` : ""}
        <button class="google-btn" data-d="signin">Iniciar sesión con Google</button>
        ${this.settings.email ? `<p class="muted small">Cuenta: ${esc(this.settings.email)}</p>` : ""}
        <p class="small"><a href="#" data-d="client">Cambiar ID de cliente</a></p>`;
    } else {
      const folder = this.settings.folder;
      const current = this.app.driveFile?.id;
      const shown = this.files.filter((f) => f.name.toLowerCase().includes(this.filter.toLowerCase()));
      const items = shown
        .map(
          (f) => `<li><button data-file="${esc(f.id)}" class="${f.id === current ? "current" : ""}" title="${esc(f.name)}">
            <span class="name">${esc(f.name.replace(/\.excalidraw$/i, ""))}</span><span class="date">${esc(when(f.modifiedTime))}</span></button></li>`,
        )
        .join("");
      const local = !this.app.driveFile;
      this.panel.innerHTML = `${head}
        <div class="account"><span title="${esc(this.settings.email)}">${esc(this.settings.email)}</span>
          <a href="#" data-d="switch">Cambiar cuenta</a> · <a href="#" data-d="signout">Salir</a></div>
        <div class="folder"><span>📁 ${folder ? esc(folder.name) : "<i>sin carpeta</i>"}</span><a href="#" data-d="folder">${folder ? "Cambiar" : "Elegir carpeta"}</a></div>
        ${
          folder
            ? `<div class="drive-actions">
                <button data-d="new" title="Crear un dibujo nuevo en la carpeta">+ Nuevo</button>
                <button data-d="refresh" title="Actualizar la lista">⟳</button>
                <input id="drive-filter" placeholder="Buscar…" value="${esc(this.filter)}">
              </div>
              <ul class="drive-files">${this.loading && !this.files.length ? `<li class="muted">Cargando…</li>` : items || `<li class="muted">${this.filter ? "Sin resultados." : "No hay dibujos .excalidraw en esta carpeta."}</li>`}</ul>
              <button class="${local ? "primary" : ""}" data-d="save-copy">${local ? "Guardar este dibujo en Drive" : "Guardar una copia en Drive"}</button>`
            : ""
        }`;
    }
    this.bindPanel();
  }

  private bindPanel(): void {
    this.panel.querySelectorAll<HTMLElement>("[data-d]").forEach((el) => {
      el.onclick = (e) => {
        e.preventDefault();
        void this.action(el.dataset.d!);
      };
    });
    this.panel.querySelectorAll<HTMLButtonElement>("[data-file]").forEach((b) => {
      b.onclick = () => {
        const f = this.files.find((x) => x.id === b.dataset.file);
        if (f) void this.openFile(f);
      };
    });
    const filter = this.panel.querySelector<HTMLInputElement>("#drive-filter");
    if (filter) {
      filter.oninput = () => {
        this.filter = filter.value;
        const pos = filter.selectionStart;
        this.render();
        const again = this.panel.querySelector<HTMLInputElement>("#drive-filter")!;
        again.focus();
        again.setSelectionRange(pos, pos);
      };
    }
  }

  private async action(name: string): Promise<void> {
    switch (name) {
      case "close":
        this.panel.hidden = true;
        return;
      case "save-client": {
        const id = this.panel.querySelector<HTMLInputElement>("#drive-client-id")!.value.trim();
        if (!/\.apps\.googleusercontent\.com$/.test(id)) {
          this.app.toast("El ID de cliente debe terminar en .apps.googleusercontent.com", true);
          return;
        }
        this.settings.clientId = id;
        this.client = new DriveClient(id, this.settings.email);
        this.saveSettings();
        this.render();
        return;
      }
      case "client":
        this.client?.signOut();
        this.client = null;
        this.settings.clientId = "";
        this.saveSettings();
        this.render();
        return;
      case "signin":
        await this.signIn(false);
        return;
      case "switch":
        if (!(await this.flushOrConfirm())) return;
        this.client?.signOut();
        this.files = [];
        await this.signIn(true);
        return;
      case "signout":
        if (!(await this.flushOrConfirm())) return;
        this.client?.signOut();
        this.files = [];
        this.render();
        return;
      case "folder":
        this.openFolderModal();
        return;
      case "refresh":
        await this.refresh();
        return;
      case "new":
        await this.newDrawing();
        return;
      case "save-copy":
        await this.saveToDrive();
        return;
    }
  }

  // ---------------------------------------------------------------- sesión

  private async signIn(selectAccount: boolean): Promise<boolean> {
    if (!this.client) return false;
    try {
      await this.client.signIn(selectAccount);
      const user = await this.client.user();
      if (user.emailAddress !== this.settings.email) {
        this.settings.email = user.emailAddress;
        this.client.loginHint = user.emailAddress;
        this.saveSettings();
      }
      this.app.toast(`Conectado a Google Drive como ${user.emailAddress}.`);
      this.render();
      if (!this.settings.folder) this.openFolderModal();
      else void this.refresh();
      if (this.app.driveFile?.pending) void this.saveNow();
      return true;
    } catch (err) {
      this.app.toast(err instanceof Error ? err.message : String(err), true);
      this.render();
      return false;
    }
  }

  /** Inicia sesión si hace falta (llamar desde un clic). */
  private async ensureSignedIn(): Promise<boolean> {
    if (this.signedIn) return true;
    if (!this.client) {
      this.open();
      return false;
    }
    return this.signIn(false);
  }

  private async ensureFolder(): Promise<DriveFolder | null> {
    if (this.settings.folder) return this.settings.folder;
    this.openFolderModal();
    return null;
  }

  // ---------------------------------------------------------------- dibujos

  async refresh(): Promise<void> {
    const folder = this.settings.folder;
    if (!folder || !this.client) return;
    this.loading = true;
    this.render();
    try {
      this.files = await this.client.listDrawings(folder.id);
    } catch (err) {
      this.handleError(err);
    } finally {
      this.loading = false;
      this.render();
    }
  }

  private async openFile(f: DriveFile): Promise<void> {
    if (this.app.driveFile?.id === f.id) return;
    if (!(await this.ensureSignedIn())) return;
    if (!(await this.flushOrConfirm())) return;
    try {
      const text = await this.client!.read(f.id);
      const doc: DriveDoc = { id: f.id, name: f.name };
      const result = this.app.loadFileText(text, f.name, { drive: doc });
      if (!result) return;
      this.lastSaved = this.app.sceneJson();
      if (result.ignoredCount) {
        doc.readOnly = true;
        this.app.toast(
          `"${f.name}" tiene ${result.ignoredCount} entradas que no se pudieron leer. Para no perderlas, este dibujo no se guarda solo en Drive; usa "Guardar una copia".`,
          true,
        );
      }
      this.setStatus(doc.readOnly ? "readonly" : "saved");
      this.app.afterFileChange();
      this.render();
    } catch (err) {
      this.handleError(err);
    }
  }

  private async newDrawing(): Promise<void> {
    if (!(await this.ensureSignedIn())) return;
    const folder = await this.ensureFolder();
    if (!folder) return;
    if (!(await this.flushOrConfirm())) return;
    const answer = prompt("Nombre del dibujo nuevo:", "Sin título");
    if (answer === null) return;
    const name = withExtension(answer);
    this.app.newBlank(name);
    await this.createInDrive(name, folder);
  }

  private async saveToDrive(): Promise<void> {
    if (!(await this.ensureSignedIn())) return;
    const folder = await this.ensureFolder();
    if (!folder) return;
    const base = (this.app.fileName || "Sin título").replace(/\.(excalidraw|json)$/i, "");
    const answer = prompt(`Nombre del dibujo en "${folder.name}":`, this.app.driveFile ? `${base} (copia)` : base);
    if (answer === null) return;
    await this.createInDrive(withExtension(answer), folder);
  }

  private async createInDrive(name: string, folder: DriveFolder): Promise<void> {
    try {
      this.setStatus("saving");
      const json = this.app.sceneJson();
      const f = await this.client!.create(name, folder.id, json);
      this.app.setSource({ drive: { id: f.id, name: f.name } });
      this.app.fileName = f.name;
      this.lastSaved = json;
      this.files = [f, ...this.files.filter((x) => x.id !== f.id)];
      this.setStatus("saved");
      this.app.afterFileChange();
      this.app.toast(`Guardado en Drive: ${folder.name} / ${f.name}`);
      this.render();
    } catch (err) {
      this.handleError(err);
    }
  }

  // ---------------------------------------------------------------- guardado automático

  /** La app avisa de cada cambio en el dibujo. */
  onChange(): void {
    const doc = this.app.driveFile;
    if (!doc || doc.readOnly) return;
    if (this.app.sceneJson() !== this.lastSaved) {
      doc.pending = true;
      this.setStatus(this.signedIn ? "saving" : "pending");
    }
    clearTimeout(this.saveTimer);
    this.saveTimer = window.setTimeout(() => void this.saveNow(), AUTOSAVE_DELAY);
  }

  /** Sube el dibujo abierto si cambió. Devuelve false si quedó sin guardar. */
  async saveNow(): Promise<boolean> {
    clearTimeout(this.saveTimer);
    if (this.saving) await this.saving;
    const doc = this.app.driveFile;
    if (!doc || doc.readOnly) return true;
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
    if (!this.signedIn) {
      this.setStatus("pending");
      this.app.afterFileChange();
      return false;
    }
    this.setStatus("saving");
    this.saving = (async () => {
      try {
        const f = await this.client!.update(doc.id, json);
        if (this.app.driveFile === doc) this.lastSaved = json;
        doc.pending = false;
        this.files = [{ ...f, name: doc.name }, ...this.files.filter((x) => x.id !== f.id)];
        this.setStatus("saved");
        this.render();
        return true;
      } catch (err) {
        this.setStatus(err instanceof DriveError && err.needsSignIn ? "pending" : "error");
        if (!(err instanceof DriveError && err.needsSignIn)) this.handleError(err);
        else this.render();
        return false;
      } finally {
        this.app.afterFileChange();
      }
    })();
    const ok = await this.saving;
    this.saving = null;
    return ok;
  }

  /** Guarda antes de cambiar de dibujo; si no se puede, pregunta. */
  private async flushOrConfirm(): Promise<boolean> {
    if (await this.saveNow()) return true;
    const name = this.app.driveFile?.name ?? "el dibujo actual";
    return confirm(`No se pudieron subir a Drive los últimos cambios de "${name}". ¿Continuar igual y descartarlos?`);
  }

  /** Para Ctrl+S: guarda ya en Drive. */
  async saveShortcut(): Promise<void> {
    const doc = this.app.driveFile;
    if (doc?.readOnly) {
      this.app.toast('Este dibujo no se sobrescribe para no perder elementos no soportados. Usa "Guardar una copia en Drive".', true);
      return;
    }
    if (!this.signedIn && !(await this.ensureSignedIn())) return;
    if (await this.saveNow()) this.app.toast(`Guardado en Drive: ${doc?.name}`);
  }

  /** La app cargó o creó un dibujo local: deja de estar vinculado a Drive. */
  detach(): void {
    clearTimeout(this.saveTimer);
    this.lastSaved = "";
    this.setStatus("");
    this.render();
  }

  private setStatus(s: Status): void {
    this.status = s;
    const labels: Record<Status, string> = {
      "": "",
      saving: "Drive: guardando…",
      saved: "Drive ✓",
      pending: "Drive: cambios sin subir",
      error: "Drive: error al guardar",
      readonly: "Drive: solo lectura",
    };
    this.statusEl.textContent = labels[s];
    this.statusEl.className = `drive-status ${s}`;
    this.statusEl.hidden = !s;
    this.statusEl.title =
      s === "pending"
        ? "Inicia sesión con Google para subir los cambios"
        : s === "readonly"
          ? "Tiene elementos no soportados; usa Guardar una copia"
          : "";
  }

  private handleError(err: unknown): void {
    if (err instanceof DriveError && err.needsSignIn) {
      this.app.toast("La sesión de Google venció. Vuelve a iniciar sesión desde el panel de Drive.", true);
    } else {
      this.app.toast(err instanceof Error ? err.message : String(err), true);
    }
    this.render();
  }

  // ---------------------------------------------------------------- carpeta

  private folderTimer = 0;

  private bindFolderModal(): void {
    const modal = $("#folder-modal");
    const search = $<HTMLInputElement>("#folder-search");
    search.oninput = () => {
      clearTimeout(this.folderTimer);
      this.folderTimer = window.setTimeout(() => void this.loadFolders(search.value), 300);
    };
    $("#folder-cancel").onclick = () => (modal.hidden = true);
    modal.onclick = (e) => {
      if (e.target === modal) modal.hidden = true;
    };
    $("#folder-create").onclick = async () => {
      const name = prompt("Nombre de la carpeta nueva en Drive:", "LM Diagram");
      if (!name?.trim()) return;
      try {
        this.chooseFolder(await this.client!.createFolder(name.trim()));
      } catch (err) {
        this.handleError(err);
      }
    };
  }

  private openFolderModal(): void {
    if (!this.signedIn) return;
    $("#folder-modal").hidden = false;
    const search = $<HTMLInputElement>("#folder-search");
    search.value = "";
    search.focus();
    void this.loadFolders("");
  }

  private async loadFolders(search: string): Promise<void> {
    const list = $("#folder-list");
    list.innerHTML = `<li class="muted">Buscando…</li>`;
    try {
      const folders = await this.client!.listFolders(search);
      list.innerHTML =
        folders.map((f) => `<li><button data-folder="${esc(f.id)}">📁 ${esc(f.name)}</button></li>`).join("") ||
        `<li class="muted">No se encontraron carpetas.</li>`;
      list.querySelectorAll<HTMLButtonElement>("[data-folder]").forEach((b) => {
        b.onclick = () => this.chooseFolder(folders.find((f) => f.id === b.dataset.folder)!);
      });
    } catch (err) {
      list.innerHTML = "";
      this.handleError(err);
    }
  }

  private chooseFolder(folder: DriveFolder): void {
    $("#folder-modal").hidden = true;
    this.settings.folder = { id: folder.id, name: folder.name };
    this.saveSettings();
    this.files = [];
    this.filter = "";
    this.open();
    void this.refresh();
  }
}
