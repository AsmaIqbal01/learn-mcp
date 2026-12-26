// Vite (the Cloudflare Vite plugin, and Vitest) turns `import text from "./x.md?raw"` into
// the file's text at build time, so a skill's Markdown is bundled into the Worker, which
// has no filesystem to read it from at run time. This tells tsc what such an import is.
// The pattern is "*?raw", as in Vite's own types: TypeScript 7 doesn't match a relative
// import such as "./x.md?raw" against the narrower "*.md?raw".
declare module "*?raw" {
  const text: string;
  export default text;
}
