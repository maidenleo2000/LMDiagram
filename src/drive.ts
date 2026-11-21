// Cliente mínimo de Google Drive: inicio de sesión con Google Identity
// Services (modelo de token, solo en memoria) y llamadas REST a Drive v3.
// El token nunca se guarda en disco ni en localStorage.

const GIS_SRC = "https://accounts.google.com/gsi/client";
const API = "https://www.googleapis.com/drive/v3";
const UPLOAD = "https://www.googleapis.com/upload/drive/v3";
const FOLDER_MIME = "application/vnd.google-apps.folder";

/** Acceso completo a Drive: permite ver y editar todos los .excalidraw de la carpeta elegida. */
export const DRIVE_SCOPE = "https://www.googleapis.com/auth/drive";
export const EXCALIDRAW_MIME = "application/vnd.excalidraw+json";

export interface DriveFile {
  id: string;
  name: string;
  modifiedTime?: string;
}

export interface DriveFolder {
  id: string;
  name: string;
}

export interface DriveUser {
  displayName: string;
  emailAddress: string;
}

export class DriveError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
  }
  get needsSignIn(): boolean {
    return this.status === 401;
  }
}

interface TokenResponse {
  access_token?: string;
  expires_in?: number | string;
  error?: string;
  error_description?: string;
}

/* eslint-disable @typescript-eslint/no-explicit-any */
const gis = () => (window as any).google?.accounts?.oauth2;

let gisLoading: Promise<void> | null = null;

function loadGis(): Promise<void> {
  if (gis()) return Promise.resolve();
  gisLoading ??= new Promise<void>((resolve, reject) => {
    const s = document.createElement("script");
    s.src = GIS_SRC;
    s.async = true;
    s.onload = () => resolve();
    s.onerror = () => {
      gisLoading = null;
      reject(new DriveError("No se pudo cargar el inicio de sesión de Google. ¿Hay conexión a internet?"));
    };
    document.head.appendChild(s);
  });
  return gisLoading;
}

/** Escapa un valor para usarlo entre comillas simples en una consulta de Drive. */
const q = (s: string) => s.replace(/\\/g, "\\\\").replace(/'/g, "\\'");

export class DriveClient {
  private token: string | null = null;
  private expiresAt = 0;
  private tokenClient: any = null;
  private pending: { resolve: () => void; reject: (e: Error) => void } | null = null;

  constructor(
    readonly clientId: string,
    public loginHint = "",
  ) {}

  get signedIn(): boolean {
    return !!this.token && Date.now() < this.expiresAt - 60_000;
  }

  /**
   * Pide un token. Debe llamarse desde un clic del usuario: Google abre una
   * ventana emergente (que se cierra sola si ya diste permiso antes).
   */
  async signIn(selectAccount = false): Promise<void> {
    await loadGis();
    if (!this.tokenClient) {
      this.tokenClient = gis().initTokenClient({
        client_id: this.clientId,
        scope: DRIVE_SCOPE,
        callback: (r: TokenResponse) => this.onToken(r),
        error_callback: (e: { type?: string; message?: string }) => this.onTokenError(e),
      });
    }
    await new Promise<void>((resolve, reject) => {
      this.pending?.reject(new DriveError("Se reemplazó el pedido de inicio de sesión."));
      this.pending = { resolve, reject };
      this.tokenClient.requestAccessToken({
        prompt: selectAccount ? "select_account" : "",
        login_hint: this.loginHint || undefined,
      });
    });
  }

  private onToken(r: TokenResponse): void {
    const p = this.pending;
    this.pending = null;
    if (r.error || !r.access_token) {
      p?.reject(new DriveError(`Google rechazó el inicio de sesión: ${r.error_description ?? r.error ?? "sin token"}`));
      return;
    }
    if (!gis().hasGrantedAllScopes(r, DRIVE_SCOPE)) {
      p?.reject(new DriveError("No se dio permiso para usar Google Drive. Vuelve a intentarlo y marca la casilla de Drive."));
      return;
    }
    this.token = r.access_token;
    this.expiresAt = Date.now() + Number(r.expires_in ?? 3600) * 1000;
    p?.resolve();
  }

  private onTokenError(e: { type?: string; message?: string }): void {
    const p = this.pending;
    this.pending = null;
    const msg =
      e.type === "popup_closed"
        ? "Se cerró la ventana de Google antes de terminar."
        : e.type === "popup_failed_to_open"
          ? "El navegador bloqueó la ventana de Google. Permite las ventanas emergentes para esta página."
          : `No se pudo iniciar sesión con Google (${e.type ?? e.message ?? "error"}).`;
    p?.reject(new DriveError(msg));
  }

  signOut(): void {
    if (this.token) gis()?.revoke(this.token, () => undefined);
    this.token = null;
    this.expiresAt = 0;
  }

  private async request(url: string, init: RequestInit = {}): Promise<Response> {
    if (!this.signedIn) throw new DriveError("Hay que iniciar sesión con Google.", 401);
    let res: Response;
    try {
      res = await fetch(url, { ...init, headers: { ...(init.headers ?? {}), Authorization: `Bearer ${this.token}` } });
    } catch {
      throw new DriveError("No hay conexión con Google Drive.");
    }
    if (res.status === 401) {
      this.token = null;
      throw new DriveError("La sesión de Google venció.", 401);
    }
    if (!res.ok) {
      let detail = "";
      try {
        detail = (await res.json())?.error?.message ?? "";
      } catch {
        /* sin cuerpo JSON */
      }
      throw new DriveError(`Google Drive respondió ${res.status}${detail ? `: ${detail}` : ""}`, res.status);
    }
    return res;
  }

  private async json<T>(url: string, init?: RequestInit): Promise<T> {
    return (await this.request(url, init)).json() as Promise<T>;
  }

  user(): Promise<DriveUser> {
    return this.json<{ user: DriveUser }>(`${API}/about?fields=user(displayName,emailAddress)`).then((r) => r.user);
  }

  async listFolders(search: string): Promise<DriveFolder[]> {
    let query = `mimeType='${FOLDER_MIME}' and trashed=false`;
    if (search.trim()) query += ` and name contains '${q(search.trim())}'`;
    const params = new URLSearchParams({
      q: query,
      fields: "files(id,name)",
      orderBy: "modifiedTime desc",
      pageSize: "50",
      supportsAllDrives: "true",
      includeItemsFromAllDrives: "true",
    });
    return (await this.json<{ files: DriveFolder[] }>(`${API}/files?${params}`)).files;
  }

  createFolder(name: string): Promise<DriveFolder> {
    return this.json<DriveFolder>(`${API}/files?fields=id,name&supportsAllDrives=true`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name, mimeType: FOLDER_MIME }),
    });
  }

  /** Todos los .excalidraw de la carpeta, del más reciente al más viejo. */
  async listDrawings(folderId: string): Promise<DriveFile[]> {
    const out: DriveFile[] = [];
    let pageToken = "";
    do {
      const params = new URLSearchParams({
        q: `'${q(folderId)}' in parents and trashed=false and mimeType!='${FOLDER_MIME}'`,
        fields: "nextPageToken,files(id,name,modifiedTime)",
        orderBy: "modifiedTime desc",
        pageSize: "200",
        supportsAllDrives: "true",
        includeItemsFromAllDrives: "true",
      });
      if (pageToken) params.set("pageToken", pageToken);
      const r = await this.json<{ files: DriveFile[]; nextPageToken?: string }>(`${API}/files?${params}`);
      out.push(...r.files.filter((f) => /\.excalidraw$/i.test(f.name)));
      pageToken = r.nextPageToken ?? "";
    } while (pageToken);
    return out;
  }

  async read(id: string): Promise<string> {
    return (await this.request(`${API}/files/${encodeURIComponent(id)}?alt=media&supportsAllDrives=true`)).text();
  }

  create(name: string, folderId: string, content: string): Promise<DriveFile> {
    const boundary = `lmdiagram${Math.random().toString(36).slice(2)}`;
    const meta = JSON.stringify({ name, parents: [folderId], mimeType: EXCALIDRAW_MIME });
    const body =
      `--${boundary}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${meta}\r\n` +
      `--${boundary}\r\nContent-Type: ${EXCALIDRAW_MIME}\r\n\r\n${content}\r\n--${boundary}--`;
    return this.json<DriveFile>(
      `${UPLOAD}/files?uploadType=multipart&fields=id,name,modifiedTime&supportsAllDrives=true`,
      { method: "POST", headers: { "Content-Type": `multipart/related; boundary=${boundary}` }, body },
    );
  }

  update(id: string, content: string): Promise<DriveFile> {
    return this.json<DriveFile>(
      `${UPLOAD}/files/${encodeURIComponent(id)}?uploadType=media&fields=id,name,modifiedTime&supportsAllDrives=true`,
      { method: "PATCH", headers: { "Content-Type": EXCALIDRAW_MIME }, body: content },
    );
  }
}
