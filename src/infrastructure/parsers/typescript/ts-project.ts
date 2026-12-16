import { Project, ts } from "ts-morph";
import { TsConfigResolution } from "./tsconfig-resolution.js";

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
      moduleResolution: ts.ModuleResolutionKind.Node10,
      experimentalDecorators: true,
      jsx: ts.JsxEmit.Preserve,
    },
  });
  return { project, resolution };
}
