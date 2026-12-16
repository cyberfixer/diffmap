import type { FileChange } from "../domain/file-change.js";

/**
 * Where a line of head was at the base, read from the diff. A file the diff does not
 * list is the same at both ends: same path, same lines. A line the change added was
 * nowhere before.
 */
export class BaseLines {
  private readonly byHeadPath = new Map<string, FileChange>();
  private readonly byBasePath = new Map<string, FileChange>();

  constructor(changes: readonly FileChange[]) {
    for (const fc of changes) {
      if (fc.headPath) this.byHeadPath.set(fc.headPath, fc);
      if (fc.basePath) this.byBasePath.set(fc.basePath, fc);
    }
  }

  /** The base file and line of `line` (1-based) of `headPath`, or null when the change wrote that line. */
  at(headPath: string, line: number): { path: string; line: number } | null {
    const fc = this.byHeadPath.get(headPath);
    if (!fc) return { path: headPath, line };
    if (!fc.basePath || fc.addedLines.has(line)) return null;
    return { path: fc.basePath, line: line + shift(fc, line) };
  }

  /**
   * The path symbols of a base file are known by: the file's path at head, or its base
   * path when it was deleted (as the diff names it, so ids match the changed symbols').
   */
  pathOf(basePath: string): string {
    return this.byBasePath.get(basePath)?.path ?? basePath;
  }
}

/**
 * How far a kept head line moved from the base: lines removed before it, less lines
 * added before it. The diff lines come in file order, so the walk stops past it.
 */
function shift(fc: FileChange, line: number): number {
  let by = 0;
  for (const d of fc.lines) {
    if (d.type === "ctx" && d.oldLine !== null && d.newLine !== null) {
      if (d.newLine > line) break;
      by = d.oldLine - d.newLine; // exact here; what changes after it is listed next
    } else if (d.type === "add" && d.newLine !== null) {
      if (d.newLine > line) break;
      by--;
    } else if (d.type === "del" && d.oldLine !== null) {
      if (d.oldLine > line + by) break; // removed after the line: does not move it
      by++;
    }
  }
  return by;
}
