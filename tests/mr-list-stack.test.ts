import { describe, it, expect } from "vitest";
import { mergeRequestsPage } from "../src/interfaces/server/pages.js";
import { gitlabProfile } from "../src/interfaces/server/host-profile.js";
import type { MergeRequestSummary } from "../src/application/ports/merge-request.port.js";

const mr = (iid: number, source: string, target: string, state = "opened"): MergeRequestSummary => ({
  iid, title: `MR ${iid}`, state, draft: false, author: { name: "Sara K", username: "sara" },
  sourceBranch: source, targetBranch: target, updatedAt: "2026-11-01T00:00:00Z", webUrl: `w/${iid}`, comments: 0, labels: [],
});

function page(items: MergeRequestSummary[]): string {
  return mergeRequestsPage({
    user: { name: "Ali R", username: "ali", avatarUrl: null },
    host: gitlabProfile("https://gitlab.test"),
    project: { path: "team/api", name: "Team / API", description: "", webUrl: "w", lastActivityAt: "", repositoryBytes: 1 },
    state: "opened", order: "updated_desc", maxRepoBytes: null,
    mergeRequests: { items, page: 1, hasMore: false },
  });
}
/** The list as "iid at depth", in page order. */
function shape(html: string): string[] {
  const out: string[] = [];
  let depth = 0;
  for (const t of html.slice(html.indexOf('<ul class="list mrs">')).matchAll(/<ul class="stree[^"]*">|<\/ul>|class="ref">!(\d+)/g)) {
    if (t[0].startsWith("<ul")) depth++;
    else if (t[0] === "</ul>") { if (--depth < 0) break; }
    else out.push(`${t[1]}@${depth}`);
  }
  return out;
}

describe("stacked merge requests in the list", () => {
  it("lists a stack together as a tree, the base first, where its first member would be", () => {
    // Newest first: !45 is on !43, which is on !42; !44 is also on !42; !50 is on its own.
    const html = page([mr(45, "c", "b"), mr(50, "x", "main"), mr(42, "a", "main"), mr(43, "b", "a"), mr(44, "d", "a")]);
    expect(shape(html)).toEqual(["42@1", "43@2", "45@3", "44@2", "50@0"]);
    expect(html.match(/class="sgrp"/g)).toHaveLength(1);
    expect(html).toContain("Stack · 4 merge requests");
    expect(html.match(/class="pill stk"/g)).toHaveLength(3); // each one built on another says which
  });

  it("leaves merged ones and loops alone", () => {
    // !43 targets !42's branch, but !42 is merged: no stack.
    expect(page([mr(42, "a", "main", "merged"), mr(43, "b", "a")])).not.toContain('class="sgrp"');
    // Two that target each other's branches still show once each.
    expect(shape(page([mr(1, "a", "b"), mr(2, "b", "a")])).map((x) => x.split("@")[0]).sort()).toEqual(["1", "2"]);
  });
});
