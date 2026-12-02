import type { ProjectOrder, ProjectSummary } from "./ports/merge-request.port.js";

/** A group (or a personal namespace) seen as a folder of projects. */
export interface FolderSummary {
  path: string; // e.g. "team/backend"
  name: string; // e.g. "Backend", GitLab's name for the group
  /** Projects anywhere inside it, subgroups included. */
  projectCount: number;
  /** Groups directly inside it. */
  folderCount: number;
  /** The newest activity of any project inside it. */
  lastActivityAt: string;
}

/** What one folder holds: its subgroups first, then its own projects, like GitLab's group page. */
export interface FolderView {
  path: string; // "" for the top
  name: string;
  /** The folders above it, outermost first, each with its path and name. */
  parents: { path: string; name: string }[];
  folders: FolderSummary[];
  projects: ProjectSummary[];
}

/**
 * The names GitLab gives each group, read from projects' full names:
 * "Team / Backend / API" at team/backend/api names team "Team" and team/backend "Backend".
 */
function groupNames(projects: ProjectSummary[]): Map<string, string> {
  const names = new Map<string, string>();
  for (const p of projects) {
    const parts = p.path.split("/");
    const named = p.name.split(" / ");
    if (named.length !== parts.length) continue; // a name with " / " in it: fall back to paths
    for (let i = 0; i < parts.length - 1; i++) {
      const at = parts.slice(0, i + 1).join("/");
      if (!names.has(at)) names.set(at, named[i]);
    }
  }
  return names;
}

const newest = (a: string, b: string): string => (Date.parse(b) > Date.parse(a) ? b : a);

/**
 * The contents of the folder at `path` ("" for the top), from a list of projects
 * with full paths, sorted by name or by newest activity. Returns null when no
 * project lies inside it.
 */
export function folderView(projects: ProjectSummary[], path: string, order: ProjectOrder = "name"): FolderView | null {
  const prefix = path ? `${path}/` : "";
  const inside = projects.filter((p) => p.path.startsWith(prefix));
  if (path && inside.length === 0) return null;
  const names = groupNames(projects);
  const nameOf = (at: string) => names.get(at) ?? at.slice(at.lastIndexOf("/") + 1);

  const folders = new Map<string, FolderSummary & { children: Set<string> }>();
  const own: ProjectSummary[] = [];
  for (const p of inside) {
    const rest = p.path.slice(prefix.length).split("/");
    if (rest.length === 1) {
      own.push(p);
      continue;
    }
    const at = prefix + rest[0];
    let f = folders.get(at);
    if (!f) {
      f = { path: at, name: nameOf(at), projectCount: 0, folderCount: 0, lastActivityAt: p.lastActivityAt, children: new Set() };
      folders.set(at, f);
    }
    f.projectCount++;
    f.lastActivityAt = newest(f.lastActivityAt, p.lastActivityAt);
    if (rest.length > 2) f.children.add(rest[1]);
  }

  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name, undefined, { sensitivity: "base" });
  const sorter = (a: { name: string; lastActivityAt: string }, b: { name: string; lastActivityAt: string }) =>
    order === "activity" ? Date.parse(b.lastActivityAt) - Date.parse(a.lastActivityAt) || byName(a, b) : byName(a, b);
  const segments = path ? path.split("/") : [];
  return {
    path,
    name: path ? nameOf(path) : "",
    parents: segments.slice(0, -1).map((_, i) => {
      const at = segments.slice(0, i + 1).join("/");
      return { path: at, name: nameOf(at) };
    }),
    folders: [...folders.values()]
      .map(({ children, ...f }) => ({ ...f, folderCount: children.size }))
      .sort(sorter),
    projects: own.sort(sorter),
  };
}
