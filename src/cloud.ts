// Nube de LM Diagram sobre Supabase: cuentas, carpetas, diagramas y avisos en
// tiempo real. La app solo usa la clave pública; la privacidad la garantizan
// las reglas (RLS) de supabase/schema.sql.

import { createClient, type SupabaseClient } from "@supabase/supabase-js";

export interface CloudUser {
  id: string;
  email: string;
}

export interface CloudFolder {
  id: string;
  parent_id: string | null;
  name: string;
  updated_at: string;
  deleted_at: string | null;
}

export interface CloudDiagram {
  id: string;
  folder_id: string | null;
  name: string;
  version: number;
  updated_at: string;
  deleted_at: string | null;
}

export type AuthEvent = "SIGNED_IN" | "SIGNED_OUT" | "PASSWORD_RECOVERY" | "OTHER";

export interface CloudChange {
  table: "folders" | "diagrams";
  type: "INSERT" | "UPDATE" | "DELETE";
  row: Partial<CloudFolder & CloudDiagram> & { id?: string };
}

export type SaveResult = { ok: true; version: number; updated_at: string } | { ok: false };

/** Lo que la interfaz necesita de la nube (las pruebas usan una versión en memoria). */
export interface CloudBackend {
  currentUser(): Promise<CloudUser | null>;
  onAuth(cb: (user: CloudUser | null, event: AuthEvent) => void): void;
  signIn(email: string, password: string): Promise<void>;
  /** Devuelve true si hay que confirmar el email antes de entrar. */
  signUp(email: string, password: string): Promise<boolean>;
  signOut(): Promise<void>;
  resetPassword(email: string): Promise<void>;
  updatePassword(password: string): Promise<void>;
  list(): Promise<{ folders: CloudFolder[]; diagrams: CloudDiagram[] }>;
  createFolder(name: string, parentId: string | null): Promise<CloudFolder>;
  updateFolder(id: string, patch: Partial<Pick<CloudFolder, "name" | "parent_id" | "deleted_at">>): Promise<void>;
  purgeFolder(id: string): Promise<void>;
  createDiagram(name: string, folderId: string | null, content: unknown): Promise<CloudDiagram>;
  readDiagram(id: string): Promise<{ content: unknown; version: number }>;
  saveDiagram(id: string, content: unknown, expectedVersion: number): Promise<SaveResult>;
  updateDiagram(id: string, patch: Partial<Pick<CloudDiagram, "name" | "folder_id" | "deleted_at">>): Promise<void>;
  purgeDiagram(id: string): Promise<void>;
  subscribe(userId: string, cb: (change: CloudChange) => void): () => void;
}

/** Mensajes de Supabase en español. */
function friendly(err: { message?: string } | null | undefined, fallback: string): Error {
  const m = err?.message ?? "";
  const map: [RegExp, string][] = [
    [/invalid login credentials/i, "Email o contraseña incorrectos."],
    [/email not confirmed/i, "Falta confirmar el email: revisa tu correo (y la carpeta de spam)."],
    [/already registered|already been registered/i, "Ese email ya tiene una cuenta. Inicia sesión."],
    [/password should be at least|weak password/i, "La contraseña es muy corta (mínimo 6 caracteres)."],
    [/unable to validate email|invalid email/i, "El email no es válido."],
    [/rate limit|too many/i, "Demasiados intentos seguidos. Espera unos minutos."],
    [/failed to fetch|network/i, "Sin conexión con la nube."],
    [/relation .* does not exist|could not find the (function|table)/i, "Falta crear las tablas en Supabase (supabase/schema.sql)."],
  ];
  for (const [re, text] of map) if (re.test(m)) return new Error(text);
  return new Error(m ? `${fallback}: ${m}` : fallback);
}

const FOLDER_COLS = "id,parent_id,name,updated_at,deleted_at";
const DIAGRAM_COLS = "id,folder_id,name,version,updated_at,deleted_at";

export class SupabaseBackend implements CloudBackend {
  private sb: SupabaseClient;

  constructor(url: string, key: string) {
    this.sb = createClient(url, key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: true, storageKey: "lm-diagram-auth" },
    });
  }

  private static user(u: { id: string; email?: string } | null | undefined): CloudUser | null {
    return u ? { id: u.id, email: u.email ?? "" } : null;
  }

  async currentUser(): Promise<CloudUser | null> {
    const { data } = await this.sb.auth.getSession();
    return SupabaseBackend.user(data.session?.user);
  }

  onAuth(cb: (user: CloudUser | null, event: AuthEvent) => void): void {
    this.sb.auth.onAuthStateChange((event, session) => {
      const e: AuthEvent =
        event === "SIGNED_IN" || event === "SIGNED_OUT" || event === "PASSWORD_RECOVERY" ? event : "OTHER";
      // Fuera del callback: Supabase recomienda no llamar a la API desde aquí.
      setTimeout(() => cb(SupabaseBackend.user(session?.user), e), 0);
    });
  }

  async signIn(email: string, password: string): Promise<void> {
    const { error } = await this.sb.auth.signInWithPassword({ email, password });
    if (error) throw friendly(error, "No se pudo iniciar sesión");
  }

  async signUp(email: string, password: string): Promise<boolean> {
    const { data, error } = await this.sb.auth.signUp({
      email,
      password,
      options: { emailRedirectTo: location.origin + location.pathname },
    });
    if (error) throw friendly(error, "No se pudo crear la cuenta");
    // Con un email ya registrado Supabase no da error pero devuelve un usuario sin identidades.
    if (data.user && data.user.identities?.length === 0) throw new Error("Ese email ya tiene una cuenta. Inicia sesión.");
    return !data.session;
  }

  async signOut(): Promise<void> {
    await this.sb.auth.signOut();
  }

  async resetPassword(email: string): Promise<void> {
    const { error } = await this.sb.auth.resetPasswordForEmail(email, { redirectTo: location.origin + location.pathname });
    if (error) throw friendly(error, "No se pudo enviar el email");
  }

  async updatePassword(password: string): Promise<void> {
    const { error } = await this.sb.auth.updateUser({ password });
    if (error) throw friendly(error, "No se pudo cambiar la contraseña");
  }

  async list(): Promise<{ folders: CloudFolder[]; diagrams: CloudDiagram[] }> {
    const [f, d] = await Promise.all([
      this.sb.from("folders").select(FOLDER_COLS).order("name"),
      this.sb.from("diagrams").select(DIAGRAM_COLS).order("name"),
    ]);
    if (f.error) throw friendly(f.error, "No se pudieron leer las carpetas");
    if (d.error) throw friendly(d.error, "No se pudieron leer los diagramas");
    return { folders: f.data as CloudFolder[], diagrams: d.data as CloudDiagram[] };
  }

  async createFolder(name: string, parentId: string | null): Promise<CloudFolder> {
    const { data, error } = await this.sb.from("folders").insert({ name, parent_id: parentId }).select(FOLDER_COLS).single();
    if (error) throw friendly(error, "No se pudo crear la carpeta");
    return data as CloudFolder;
  }

  async updateFolder(id: string, patch: Partial<Pick<CloudFolder, "name" | "parent_id" | "deleted_at">>): Promise<void> {
    const { error } = await this.sb.from("folders").update(patch).eq("id", id);
    if (error) throw friendly(error, "No se pudo cambiar la carpeta");
  }

  async purgeFolder(id: string): Promise<void> {
    const { error } = await this.sb.from("folders").delete().eq("id", id);
    if (error) throw friendly(error, "No se pudo borrar la carpeta");
  }

  async createDiagram(name: string, folderId: string | null, content: unknown): Promise<CloudDiagram> {
    const { data, error } = await this.sb.rpc("create_diagram", { p_name: name, p_folder: folderId, p_content: content });
    if (error) throw friendly(error, "No se pudo crear el diagrama");
    const d = data as CloudDiagram & Record<string, unknown>;
    return { id: d.id, folder_id: d.folder_id, name: d.name, version: d.version, updated_at: d.updated_at, deleted_at: d.deleted_at };
  }

  async readDiagram(id: string): Promise<{ content: unknown; version: number }> {
    const [c, d] = await Promise.all([
      this.sb.from("diagram_contents").select("content").eq("diagram_id", id).single(),
      this.sb.from("diagrams").select("version").eq("id", id).single(),
    ]);
    if (c.error) throw friendly(c.error, "No se pudo abrir el diagrama");
    if (d.error) throw friendly(d.error, "No se pudo abrir el diagrama");
    return { content: c.data.content, version: d.data.version as number };
  }

  async saveDiagram(id: string, content: unknown, expectedVersion: number): Promise<SaveResult> {
    const { data, error } = await this.sb.rpc("save_diagram", { p_id: id, p_content: content, p_expected: expectedVersion });
    if (error) throw friendly(error, "No se pudo guardar en la nube");
    const row = (data as { version: number; updated_at: string }[] | null)?.[0];
    return row ? { ok: true, version: row.version, updated_at: row.updated_at } : { ok: false };
  }

  async updateDiagram(id: string, patch: Partial<Pick<CloudDiagram, "name" | "folder_id" | "deleted_at">>): Promise<void> {
    const { error } = await this.sb.from("diagrams").update(patch).eq("id", id);
    if (error) throw friendly(error, "No se pudo cambiar el diagrama");
  }

  async purgeDiagram(id: string): Promise<void> {
    const { error } = await this.sb.from("diagrams").delete().eq("id", id);
    if (error) throw friendly(error, "No se pudo borrar el diagrama");
  }

  subscribe(userId: string, cb: (change: CloudChange) => void): () => void {
    const channel = this.sb.channel(`lm-diagram-${userId}`);
    for (const table of ["folders", "diagrams"] as const) {
      channel.on(
        "postgres_changes" as never,
        { event: "*", schema: "public", table, filter: `owner=eq.${userId}` },
        (p: { eventType: CloudChange["type"]; new: CloudChange["row"]; old: CloudChange["row"] }) =>
          cb({ table, type: p.eventType, row: p.eventType === "DELETE" ? p.old : p.new }),
      );
    }
    channel.subscribe();
    return () => void this.sb.removeChannel(channel);
  }
}

/** La nube está disponible si la app se compiló con las variables de Supabase. */
export function createCloudBackend(): CloudBackend | null {
  const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
  const key = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
  return url && key ? new SupabaseBackend(url, key) : null;
}
