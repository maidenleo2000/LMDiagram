#!/usr/bin/env node
// Servidor local mínimo (sin dependencias) para la versión final de LM Diagram.
// Uso: node serve.mjs [--open] [--browser] [--port 5178]
//   --open     abre la app al iniciar (ventana de aplicación de Edge si existe)
//   --browser  con --open, usa el navegador predeterminado en vez de la ventana de app
// Solo escucha en 127.0.0.1. El puerto es fijo para que el guardado automático
// (que el navegador guarda por dirección) se conserve entre sesiones.

import { createServer, request } from "node:http";
import { readFile, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { extname, join, normalize, resolve, sep, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { spawn } from "node:child_process";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "dist");
const args = process.argv.slice(2);
const portArg = args.indexOf("--port");
const port = portArg >= 0 ? Number(args[portArg + 1]) : 5178;
const shouldOpen = args.includes("--open");
const forceBrowser = args.includes("--browser");
const HEALTH = "/__lm-diagram";

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
  ".webmanifest": "application/manifest+json",
  ".excalidraw": "application/json",
};

if (!existsSync(join(root, "index.html"))) {
  console.error("No se encontró dist\\index.html. Ejecuta primero: npm install && npm run build");
  process.exit(1);
}

// Paso único de http://127.0.0.1 a http://localhost: migrar.html (en
// 127.0.0.1) deja aquí el guardado automático y la app (en localhost) lo
// retira una vez. Solo en memoria; nunca se escribe en disco.
const MIGRATION = "/__migracion";
const MIGRATION_LIMIT = 50 * 1024 * 1024;
let migration = null;

function handleMigration(req, res) {
  if (req.method === "POST") {
    if (req.headers.origin !== `http://127.0.0.1:${port}`) return void res.writeHead(403).end();
    const chunks = [];
    let size = 0;
    req.on("data", (c) => {
      size += c.length;
      if (size > MIGRATION_LIMIT) req.destroy();
      else chunks.push(c);
    });
    req.on("end", () => {
      migration = Buffer.concat(chunks).toString("utf8");
      res.writeHead(204).end();
    });
    return;
  }
  if (req.method === "GET") {
    const body = migration;
    migration = null;
    if (body === null) return void res.writeHead(204).end();
    res.writeHead(200, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" }).end(body);
    return;
  }
  res.writeHead(405).end();
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? "/", "http://localhost");
    if (url.pathname === HEALTH) {
      res.writeHead(200, { "content-type": "text/plain" }).end("lm-diagram");
      return;
    }
    if (url.pathname === MIGRATION) {
      handleMigration(req, res);
      return;
    }
    let path = decodeURIComponent(url.pathname);
    if (path.endsWith("/")) path += "index.html";
    const file = normalize(join(root, path));
    if (file !== root && !file.startsWith(root + sep)) {
      res.writeHead(403).end();
      return;
    }
    const info = await stat(file).catch(() => null);
    if (!info?.isFile()) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" }).end("No encontrado");
      return;
    }
    res.writeHead(200, {
      "content-type": TYPES[extname(file).toLowerCase()] ?? "application/octet-stream",
      "cache-control": "no-cache",
    });
    res.end(await readFile(file));
  } catch {
    res.writeHead(500).end();
  }
});

function isOurServer() {
  return new Promise((ok) => {
    const req = request({ host: "127.0.0.1", port, path: HEALTH, timeout: 1500 }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => ok(body === "lm-diagram"));
    });
    req.on("error", () => ok(false));
    req.on("timeout", () => {
      req.destroy();
      ok(false);
    });
    req.end();
  });
}

function openApp(url) {
  const edgePaths = [
    join(process.env["ProgramFiles(x86)"] ?? "C:\\Program Files (x86)", "Microsoft", "Edge", "Application", "msedge.exe"),
    join(process.env.ProgramFiles ?? "C:\\Program Files", "Microsoft", "Edge", "Application", "msedge.exe"),
  ];
  const edge = process.platform === "win32" && !forceBrowser ? edgePaths.find((p) => existsSync(p)) : undefined;
  const opts = { detached: true, stdio: "ignore" };
  if (edge) spawn(edge, [`--app=${url}`], opts).unref();
  else if (process.platform === "win32") spawn("cmd", ["/c", "start", "", url], opts).unref();
  else if (process.platform === "darwin") spawn("open", [url], opts).unref();
  else spawn("xdg-open", [url], opts).unref();
}

// "localhost" (no 127.0.0.1): es la dirección que Google acepta para iniciar sesión.
const url = `http://localhost:${port}/`;

server.on("error", async (err) => {
  if (err.code === "EADDRINUSE" && (await isOurServer())) {
    console.log(`LM Diagram ya está en ejecución en ${url}`);
    if (shouldOpen) openApp(url);
    process.exit(0);
  }
  console.error(
    err.code === "EADDRINUSE"
      ? `El puerto ${port} está ocupado por otro programa. Prueba: node serve.mjs --open --port 5179`
      : `No se pudo iniciar el servidor: ${err.message}`,
  );
  process.exit(1);
});

server.listen(port, "127.0.0.1", () => {
  console.log(`LM Diagram disponible en ${url}`);
  console.log("Cierra esta ventana (o pulsa Ctrl+C) para detener el servidor.");
  if (shouldOpen) openApp(url);
});
