import "./style.css";
import { App } from "./app";

const app = new App();
app.start();
// Acceso para depuración desde la consola del navegador.
(window as unknown as { lmDiagram: App }).lmDiagram = app;

// PWA: instalable y usable sin conexión (no en desarrollo ni abierta como archivo).
if (import.meta.env.PROD && "serviceWorker" in navigator && location.protocol !== "file:") {
  window.addEventListener("load", () => {
    navigator.serviceWorker.register("./sw.js").catch(() => undefined);
  });
}

// App instalada: abrir los .excalidraw que el sistema le pase (doble clic en un archivo).
interface LaunchParams {
  files?: FileSystemFileHandle[];
}
const launchQueue = (window as unknown as { launchQueue?: { setConsumer(fn: (p: LaunchParams) => void): void } }).launchQueue;
launchQueue?.setConsumer(async (params) => {
  const handle = params.files?.[0];
  if (!handle) return;
  const file = await handle.getFile();
  if (app.loadFileText(await file.text(), file.name)) app.fileHandle = handle;
});
