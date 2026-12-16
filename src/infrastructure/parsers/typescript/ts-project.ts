import { Project, ts } from "ts-morph";
import { TsConfigResolution } from "./tsconfig-resolution.js";

/**
 * How imports are resolved before the repo's own configs are asked (see TsConfigResolution):
 * as a bundler does, which is how most TypeScript code today is built (Node10 is deprecated
 * in TypeScript 6). `./x.js` finds x.ts either way; `exports` and `imports` of the repo's
 * packages are read by WorkspaceResolution, since node_modules is not loaded.
 */
export const BASE_RESOLUTION = ts.ModuleResolutionKind.Bundler;

/**
 * An empty in-memory TypeScript project for the repo, mounted at "/", resolving imports
 * the way the repo's own tsconfig files say. Packages (node_modules) are never loaded.
 */
export function repoProject(configs: { path: string; source: string }[]): { project: Project; resolution: TsConfigResolution } {
  const resolution = new TsConfigResolution(configs);
  const project = new Project({
    useInMemoryFileSystem: true,
    skipAddingFilesFromTsConfig: true,
    ...(resolution.any ? { resolutionHost: resolution.host() } : {}),
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      moduleResolution: BASE_RESOLUTION,
      experimentalDecorators: true,
      jsx: ts.JsxEmit.Preserve,
    },
  });
  return { project, resolution };
}
