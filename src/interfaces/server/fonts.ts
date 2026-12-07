import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

/**
 * The page fonts (Inter for text, JetBrains Mono for code), served by diffmap itself.
 * Pages no longer wait on fonts.googleapis.com before they draw, which some company
 * networks make slow or block, and the browser keeps the files for a year.
 * The fonts come from the @fontsource packages (SIL Open Font License).
 */
const FAMILIES: { pkg: string; sheets: string[] }[] = [
  { pkg: "@fontsource/inter", sheets: ["400.css", "500.css", "600.css", "700.css"] },
  { pkg: "@fontsource/jetbrains-mono", sheets: ["400.css", "500.css", "600.css", "400-italic.css"] },
];

/** The stylesheet the pages link, and the files it may point to (name -> path on disk). */
interface Fonts {
  css: string;
  files: Map<string, string>;
}

let loaded: Fonts | null = null;

function load(): Fonts {
  if (loaded) return loaded;
  const require = createRequire(import.meta.url);
  const files = new Map<string, string>();
  let css = "";
  for (const f of FAMILIES) {
    const dir = dirname(require.resolve(`${f.pkg}/package.json`));
    for (const sheet of f.sheets) {
      // Each sheet has one @font-face per character set; the browser only downloads the sets a page uses.
      css += readFileSync(join(dir, sheet), "utf8").replace(
        /src:\s*url\(\.\/files\/([\w.-]+\.woff2)\)\s*format\('woff2'\)(?:,\s*url\([^)]*\)\s*format\('woff'\))?/g,
        (_m, name: string) => {
          files.set(name, join(dir, "files", name));
          return `src: url(/fonts/${name}) format('woff2')`;
        },
      );
    }
  }
  loaded = { css, files };
  return loaded;
}

/** The @font-face rules, pointing at /fonts/<file>.woff2. */
export function fontsCss(): string {
  return load().css;
}

/** A font file the stylesheet names, or null for any other name. */
export function fontFile(name: string): Buffer | null {
  const path = load().files.get(name);
  return path ? readFileSync(path) : null;
}
