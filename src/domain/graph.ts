import type { ChangeStatus, NamePosition, SymbolKind } from "./symbol.js";

/** A symbol on the map: either changed by the diff, or an unchanged neighbour. */
export interface GraphNode {
  id: string;              // same id scheme as ChangedSymbol.id
  file: string;
  name: string;
  kind: SymbolKind;
  changed: boolean;
  status?: ChangeStatus;   // only set when changed
  line: number;            // first line of the symbol (head, or base if removed)
  endLine?: number;        // last line of the symbol, when known
  nameAt?: NamePosition;   // where its name is written (head, or base if removed), when known
  labels: string[];        // e.g. decorators such as "@Patch(':id')"
  /** Swift: the other words Objective-C writes for it (`presentThread`, `setTitle`, `MYStore`). */
  objcNames?: string[];
  /** The project of a monorepo its file belongs to (Nx project, workspace package), when the repo has projects. */
  project?: string;
  /** Whole source of an unchanged symbol (head), so callers outside the diff can be shown in full. */
  code?: string[];
}

/** One place in the caller where the call is written. */
export interface CallSite {
  line: number;            // head line number in the caller's file
  text: string;            // that line's source text
}

export interface GraphEdge {
  from: string;            // caller id
  to: string;              // callee id
  /**
   * "calls": ordinary call resolved at head.
   * "calls-removed": a call at head to a symbol the diff removed (possible breakage).
   * "implements": `from` implements `to` (a class method implementing an interface method).
   * "uses-type": `from` writes the type `to` (`order: Order`, `implements Repo`, `Kind.Online`).
   *   Followed from a changed type to who uses it, never from a changed function to the types it mentions.
   */
  kind: "calls" | "calls-removed" | "implements" | "uses-type";
  /** Where in the caller the call is made (head line numbers). */
  sites?: CallSite[];
  /**
   * How a framework makes the link, when it is not written as a call (see parsers/nest/):
   * "http": a request to the URL of a controller method; "message" / "event": a message or
   * event sent by its name to the handler of that name; "module": a Nest module lists the class;
   * "inject": a class asks for a provider by its token; "route": an Angular route opens the component.
   */
  via?: EdgeVia;
}

export type EdgeVia = "http" | "message" | "event" | "module" | "inject" | "route";
