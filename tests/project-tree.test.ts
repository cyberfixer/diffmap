import { describe, it, expect } from "vitest";
import { folderView } from "../src/application/project-tree.js";
import type { ProjectSummary } from "../src/application/ports/merge-request.port.js";

const p = (path: string, name: string, lastActivityAt = "2026-11-01T00:00:00Z"): ProjectSummary => ({
  path, name, description: "", webUrl: "", lastActivityAt, repositoryBytes: null,
});

const projects = [
  p("team/api", "Team / API", "2026-11-20T00:00:00Z"),
  p("team/backend/auth", "Team / Backend / Auth", "2026-11-25T00:00:00Z"),
  p("team/backend/billing", "Team / Backend / Billing"),
  p("team/backend/legacy/old", "Team / Backend / Legacy / Old"),
  p("ali/notes", "Ali R / notes"),
];

describe("projects as folders", () => {
  it("shows the top groups as folders, named as in GitLab, with what they hold", () => {
    const top = folderView(projects, "")!;
    expect(top.projects).toEqual([]);
    expect(top.folders).toEqual([
      { path: "ali", name: "Ali R", projectCount: 1, folderCount: 0, lastActivityAt: "2026-11-01T00:00:00Z" },
      { path: "team", name: "Team", projectCount: 4, folderCount: 1, lastActivityAt: "2026-11-25T00:00:00Z" },
    ]);
  });

  it("opens a group: its subgroups, then its own projects, with the way back", () => {
    const team = folderView(projects, "team/backend")!;
    expect(team.name).toBe("Backend");
    expect(team.parents).toEqual([{ path: "team", name: "Team" }]);
    expect(team.folders.map((f) => [f.path, f.name, f.projectCount])).toEqual([["team/backend/legacy", "Legacy", 1]]);
    expect(team.projects.map((x) => x.path)).toEqual(["team/backend/auth", "team/backend/billing"]);
  });

  it("finds nothing for a group without projects, and doesn't mix up similar names", () => {
    expect(folderView(projects, "nope")).toBeNull();
    expect(folderView([p("team/api", "Team / API"), p("teamwork/x", "Teamwork / X")], "team")!.projects.map((x) => x.path)).toEqual(["team/api"]);
  });

  it("uses the path when a name has a slash of its own", () => {
    expect(folderView([p("a/b", "A / B / C")], "")!.folders[0].name).toBe("a");
  });
});
