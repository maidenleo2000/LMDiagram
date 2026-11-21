-- LM Diagram: esquema de la nube en Supabase.
-- Pegar completo en Supabase → SQL Editor → New query → Run. Se puede volver a
-- ejecutar sin perder datos (crea solo lo que falta).
--
-- Cada usuario ve y modifica solo lo suyo (Row Level Security). La app usa la
-- clave pública ("anon"/"publishable"); la clave secreta nunca va en la app.

create extension if not exists pgcrypto;

-- ---------------------------------------------------------------- tablas

-- Carpetas y subcarpetas de cada usuario (parent_id = null: carpeta principal).
create table if not exists public.folders (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  parent_id uuid references public.folders (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz  -- en la papelera
);

-- Datos de cada diagrama (sin el contenido, para listar rápido).
create table if not exists public.diagrams (
  id uuid primary key default gen_random_uuid(),
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  folder_id uuid references public.folders (id) on delete cascade,
  name text not null check (char_length(name) between 1 and 200),
  version integer not null default 1,  -- sube con cada guardado del contenido
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);

-- Contenido de cada diagrama: el mismo JSON de un archivo .excalidraw.
create table if not exists public.diagram_contents (
  diagram_id uuid primary key references public.diagrams (id) on delete cascade,
  owner uuid not null default auth.uid() references auth.users (id) on delete cascade,
  content jsonb not null
);

create index if not exists folders_owner_idx on public.folders (owner, parent_id);
create index if not exists diagrams_owner_idx on public.diagrams (owner, folder_id);

-- ---------------------------------------------------------------- privacidad (RLS)

-- ¿La carpeta es del usuario actual? (security definer: evita que la regla de
-- "folders" se consulte a sí misma en bucle).
create or replace function public.lm_owns_folder(p_id uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.folders where id = p_id and owner = auth.uid());
$$;

alter table public.folders enable row level security;
alter table public.diagrams enable row level security;
alter table public.diagram_contents enable row level security;

drop policy if exists "folders: dueño" on public.folders;
create policy "folders: dueño" on public.folders
  for all to authenticated
  using (owner = auth.uid())
  with check (
    owner = auth.uid()
    and (parent_id is null or public.lm_owns_folder(parent_id))
  );

drop policy if exists "diagrams: dueño" on public.diagrams;
create policy "diagrams: dueño" on public.diagrams
  for all to authenticated
  using (owner = auth.uid())
  with check (
    owner = auth.uid()
    and (folder_id is null or public.lm_owns_folder(folder_id))
  );

drop policy if exists "diagram_contents: dueño" on public.diagram_contents;
create policy "diagram_contents: dueño" on public.diagram_contents
  for all to authenticated
  using (owner = auth.uid())
  with check (
    owner = auth.uid()
    and exists (select 1 from public.diagrams d where d.id = diagram_id and d.owner = auth.uid())
  );

-- ---------------------------------------------------------------- funciones

-- Fecha de modificación de carpetas.
create or replace function public.lm_touch() returns trigger
language plpgsql as $$
begin
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists folders_touch on public.folders;
create trigger folders_touch before update on public.folders
  for each row execute function public.lm_touch();

-- Crear un diagrama con su contenido, en un solo paso.
create or replace function public.create_diagram(p_name text, p_folder uuid, p_content jsonb)
returns public.diagrams
language plpgsql security invoker set search_path = public as $$
declare
  d public.diagrams;
begin
  insert into public.diagrams (name, folder_id) values (p_name, p_folder) returning * into d;
  insert into public.diagram_contents (diagram_id, content) values (d.id, p_content);
  return d;
end $$;

-- Guardar el contenido solo si nadie lo cambió desde la versión que tiene la app.
-- Devuelve la versión nueva, o ninguna fila si hubo un cambio desde otro equipo.
create or replace function public.save_diagram(p_id uuid, p_content jsonb, p_expected integer)
returns table (version integer, updated_at timestamptz)
language plpgsql security invoker set search_path = public as $$
#variable_conflict use_column
begin
  return query
    update public.diagrams d
       set version = d.version + 1, updated_at = now()
     where d.id = p_id and d.version = p_expected
    returning d.version, d.updated_at;
  if found then
    update public.diagram_contents set content = p_content where diagram_id = p_id;
  end if;
end $$;

-- ---------------------------------------------------------------- tiempo real

-- Avisa a los otros equipos abiertos cuando cambian carpetas o diagramas.
do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'folders') then
    alter publication supabase_realtime add table public.folders;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and tablename = 'diagrams') then
    alter publication supabase_realtime add table public.diagrams;
  end if;
end $$;
