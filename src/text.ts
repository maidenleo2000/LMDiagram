// Medición y ajuste de texto. Usa un canvas creado al primer uso para que el
// módulo también pueda cargarse fuera del navegador (pruebas).

let measureCtx: CanvasRenderingContext2D | null = null;

// Fuera del navegador se usa una estimación (ancho medio por carácter).
const estimator = {
  font: "",
  measureText(s: string) {
    const size = parseFloat(this.font) || 20;
    return { width: [...s].length * size * 0.55 };
  },
};

function ctx(): Pick<CanvasRenderingContext2D, "font" | "measureText"> {
  if (typeof document === "undefined") return estimator as unknown as CanvasRenderingContext2D;
  if (!measureCtx) {
    measureCtx = document.createElement("canvas").getContext("2d")!;
  }
  return measureCtx;
}

// Los números de familia son los del formato .excalidraw. LM Diagram no
// incluye las fuentes de Excalidraw: usa fuentes del sistema equivalentes.
export const FONT_HAND = 1;
export const FONT_NORMAL = 2;
export const FONT_CODE = 3;

export function fontStack(family: number | undefined): string {
  switch (family) {
    case 2:
    case 6:
    case 7:
      return '"Segoe UI", Helvetica, Arial, sans-serif';
    case 3:
    case 8:
      return '"Cascadia Code", Consolas, "Courier New", monospace';
    default:
      return '"Segoe Print", "Comic Sans MS", "Bradley Hand", cursive';
  }
}

export function fontString(size: number, family: number | undefined): string {
  return `${size}px ${fontStack(family)}`;
}

export function measureText(
  text: string,
  size: number,
  family: number | undefined,
  lineHeight: number,
): { width: number; height: number } {
  const c = ctx();
  c.font = fontString(size, family);
  const lines = text.split("\n");
  let width = 0;
  for (const line of lines) width = Math.max(width, c.measureText(line).width);
  return { width: Math.ceil(width), height: lines.length * size * lineHeight };
}

export function wrapText(
  text: string,
  size: number,
  family: number | undefined,
  maxWidth: number,
): string {
  if (!(maxWidth > 0)) return text;
  const c = ctx();
  c.font = fontString(size, family);
  const fits = (s: string) => c.measureText(s).width <= maxWidth;
  const out: string[] = [];
  for (const paragraph of text.split("\n")) {
    if (paragraph === "") {
      out.push("");
      continue;
    }
    let line = "";
    for (const word of paragraph.split(" ")) {
      const candidate = line ? `${line} ${word}` : word;
      if (fits(candidate)) {
        line = candidate;
        continue;
      }
      if (line) out.push(line);
      if (fits(word)) {
        line = word;
        continue;
      }
      // Palabra más larga que el ancho: se corta por caracteres.
      let chunk = "";
      for (const ch of word) {
        if (chunk && !fits(chunk + ch)) {
          out.push(chunk);
          chunk = ch;
        } else {
          chunk += ch;
        }
      }
      line = chunk;
    }
    out.push(line);
  }
  return out.join("\n");
}
