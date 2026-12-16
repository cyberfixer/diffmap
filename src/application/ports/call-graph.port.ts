import type { GraphEdge, GraphNode } from "../../domain/graph.js";
import type { FileChange } from "../../domain/file-change.js";

export interface CallGraphInput {
  /** Every source file of this language at the head revision. */
  files: { path: string; source: string }[];
  /** Ids of changed symbols that still exist at head. */
  changedIds: string[];
  /** Symbols the diff removed (they no longer exist at head), with the names Objective-C called them by (Swift). */
  removed: { id: string; name: string; objcNames?: string[] }[];
  /** How many hops of callers and callees to include around changed symbols. */
  depth: number;
  /**
   * The changed files of this language as they were at base, before the change: what a removed
   * symbol looked like there (Nest: the route of a deleted endpoint, which only the old file has).
   */
  baseFiles?: { path: string; source: string }[];
  /** Other files the builder asked for (see CallGraphPort.wantsConfig), e.g. tsconfig.json. */
  configs?: { path: string; source: string }[];
  /**
   * The repo before the change (at the merge base), for a builder that reads it
   * (CallGraphPort.readsBase), and only when the change removed something: who used
   * the removed code is asked of the code that still had it, not guessed from names.
   */
  base?: BaseRevision;
}

/** The repo at the merge base, as one graph builder sees it. */
export interface BaseRevision {
  /** Every source file of this builder's languages at the base. */
  files: { path: string; source: string }[];
  /** The config files it asked for, at the base. */
  configs?: { path: string; source: string }[];
  /** Every file the change touched, to find where a head line was at the base (see BaseLines). */
  changes: FileChange[];
}

export interface CallGraphResult {
  nodes: GraphNode[]; // changed symbols plus neighbours (removed symbols excluded)
  edges: GraphEdge[];
  /** Every name the repo defines a symbol under in these files, as code writes it (`load`, `Store`). */
  names?: string[];
}

/**
 * Builds the call graph around changed symbols. Only calls that resolve to
 * code inside the repo become edges; external packages are ignored.
 */
export interface CallGraphPort {
  readonly supportedExtensions: readonly string[];
  /** True when calls in this file are resolved by a compiler (not by matching names). */
  isExact?(path: string): boolean;
  /** Files besides its sources that tell it how to read them (TypeScript: tsconfig.json for import aliases). */
  wantsConfig?(path: string): boolean;
  /** Whether it finds callers of removed code in the repo before the change, and so wants `base` (CallGraphInput). */
  readonly readsBase?: boolean;
  build(input: CallGraphInput): CallGraphResult;
}
