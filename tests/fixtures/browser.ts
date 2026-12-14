import { Script } from "node:vm";
import { JSDOM, VirtualConsole } from "jsdom";

/**
 * The page scripts are plain JavaScript kept in TypeScript strings, so neither the
 * compiler nor the linter sees them. These helpers check them the way a browser would.
 */

/** The code of every inline `<script>` that runs (JSON data blocks are left out). */
export function inlineScripts(html: string): string[] {
  const out: string[] = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/g)) {
    const type = /\btype\s*=\s*["']?([^"'\s>]+)/.exec(m[1] ?? "")?.[1];
    if (type && !/^(text|application)\/javascript$|^module$/.test(type)) continue;
    if (/\bsrc\s*=/.test(m[1] ?? "")) continue;
    out.push(m[2]);
  }
  return out;
}

/** The syntax errors in a page's scripts, each with the start of the script it is in. */
export function scriptSyntaxErrors(html: string): string[] {
  const errors: string[] = [];
  for (const code of inlineScripts(html)) {
    try {
      new Script(code);
    } catch (e) {
      errors.push(`${(e as Error).message} in: ${code.trim().slice(0, 80)}`);
    }
  }
  return errors;
}

/**
 * Load a page in jsdom, run its scripts, and return the errors they threw, with the
 * window, to look at what they did. Browser APIs jsdom lacks are given quiet stand-ins.
 * `fetch` answers every call with an empty JSON object unless `fetchJson` says otherwise.
 */
export async function runPage(
  html: string,
  options: { url?: string; referrer?: string; fetchJson?: (url: string, init?: RequestInit) => unknown } = {},
): Promise<{ errors: string[]; window: JSDOM["window"]; fetched: string[] }> {
  const errors: string[] = [];
  const fetched: string[] = [];
  const virtualConsole = new VirtualConsole();
  virtualConsole.on("jsdomError", (e) => {
    // jsdom does not lay pages out or parse every CSS feature: that is not the page's fault.
    if (/Could not parse CSS stylesheet|Not implemented: (window\.scrollTo|HTMLCanvasElement)/.test(e.message)) return;
    errors.push(e.message + (e.cause ? `: ${(e.cause as Error).stack ?? e.cause}` : ""));
  });
  const dom = new JSDOM(html, {
    url: options.url ?? "http://map.test/",
    ...(options.referrer ? { referrer: options.referrer } : {}),
    runScripts: "dangerously",
    pretendToBeVisual: true,
    virtualConsole,
    beforeParse(window) {
      const w = window as unknown as Record<string, unknown>;
      class Observer {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
        takeRecords(): unknown[] {
          return [];
        }
      }
      w.IntersectionObserver = Observer;
      w.ResizeObserver = Observer;
      w.matchMedia = (query: string) => ({
        matches: false, media: query, onchange: null,
        addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {}, dispatchEvent: () => false,
      });
      const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
      proto.scrollIntoView = function () {};
      proto.scrollTo = function () {};
      proto.scrollBy = function () {};
      w.scrollTo = () => {};
      w.scrollBy = () => {};
      w.fetch = async (input: string | URL, init?: RequestInit) => {
        const url = String(input);
        fetched.push(url);
        const body = options.fetchJson?.(url, init) ?? {};
        return new Response(JSON.stringify(body), { status: 200, headers: { "Content-Type": "application/json" } });
      };
    },
  });
  // Let the scripts' first timers and fetches finish.
  await new Promise((r) => setTimeout(r, 50));
  return { errors, window: dom.window, fetched };
}
