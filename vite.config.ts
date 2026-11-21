import { defineConfig, type Plugin } from "vite";

// Incrusta el JS y el CSS en dist/index.html para que la versión final
// funcione tanto servida por HTTP como abierta directamente (file://).
function inlineIntoHtml(): Plugin {
  return {
    name: "lm-inline-into-html",
    apply: "build",
    enforce: "post",
    generateBundle(_options, bundle) {
      const html = bundle["index.html"];
      if (!html || html.type !== "asset") return;
      let source = String(html.source);
      const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      for (const [name, chunk] of Object.entries(bundle)) {
        if (chunk.type === "chunk" && chunk.isEntry) {
          const tag = new RegExp(`<script[^>]*src="[^"]*${escape(name)}"[^>]*></script>`);
          const code = chunk.code.replace(/<\/script/gi, "<\\/script");
          source = source.replace(tag, () => `<script type="module">\n${code}</script>`);
          delete bundle[name];
        } else if (chunk.type === "asset" && name.endsWith(".css")) {
          const tag = new RegExp(`<link[^>]*href="[^"]*${escape(name)}"[^>]*>`);
          source = source.replace(tag, () => `<style>\n${String(chunk.source)}</style>`);
          delete bundle[name];
        }
      }
      html.source = source;
    },
  };
}

export default defineConfig({
  base: "./",
  build: {
    modulePreload: false,
    cssCodeSplit: false,
    assetsInlineLimit: 100_000_000,
    rollupOptions: { output: { inlineDynamicImports: true } },
  },
  plugins: [inlineIntoHtml()],
});
