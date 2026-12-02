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

  it("sorts by name, or newest activity first", () => {
    const byActivity = folderView(projects, "team/backend", "activity")!;
    expect(byActivity.projects.map((x) => x.path)).toEqual(["team/backend/auth", "team/backend/billing"]);
    const team = folderView([p("t/a", "T / A", "2026-01-01T00:00:00Z"), p("t/z", "T / Z", "2026-12-01T00:00:00Z")], "t", "activity")!;
    expect(team.projects.map((x) => x.path)).toEqual(["t/z", "t/a"]);
    expect(folderView([p("t/a", "T / A", "2026-01-01T00:00:00Z"), p("t/z", "T / Z", "2026-12-01T00:00:00Z")], "t", "name")!.projects.map((x) => x.path)).toEqual(["t/a", "t/z"]);
  });

  it("uses the path when a name has a slash of its own", () => {
    expect(folderView([p("a/b", "A / B / C")], "")!.folders[0].name).toBe("a");
  });
});

describe("folder pages", () => {
  it("show 50 entries a page, folders first", async () => {
    const { projectsPage } = await import("../src/interfaces/server/pages.js");
    const { gitlabProfile } = await import("../src/interfaces/server/host-profile.js");
    const many = [...Array.from({ length: 10 }, (_, i) => p(`g/sub${i}/x`, `G / Sub${i} / X`)), ...Array.from({ length: 45 }, (_, i) => p(`g/p${String(i).padStart(2, "0")}`, `G / P${String(i).padStart(2, "0")}`))];
    const folder = folderView(many, "g")!;
    const view = { user: { name: "A", username: "a" }, host: gitlabProfile("https://gitlab.test"), search: "", order: "name" as const, maxRepoBytes: null, folder };
    const one = projectsPage({ ...view, folderPage: 1 });
    expect(one).toContain("Subgroups · 10");
    expect(one).toContain("Projects · 45");
    expect(one).toContain('href="/g/p39/-/merge_requests"');
    expect(one).not.toContain('href="/g/p40/-/merge_requests"');
    expect(one).toContain('href="/groups/g?page=2" rel="next"');
    const two = projectsPage({ ...view, folderPage: 2 });
    expect(two).not.toContain("Subgroups ·");
    expect(two).toContain('href="/g/p44/-/merge_requests"');
    expect(two).toContain('href="/groups/g?page=1" rel="prev"');
  });
});
