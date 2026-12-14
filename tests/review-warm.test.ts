import { describe, it, expect } from "vitest";
import { ReviewMergeRequestUseCase } from "../src/application/use-cases/review-merge-request.js";
import type { MergeRequestHostPort, MergeRequestInfo } from "../src/application/ports/merge-request.port.js";
import type { AnalysisResult } from "../src/domain/analysis-result.js";

const mrOf = (iid: number, bytes: number | null = 1): MergeRequestInfo => ({
  projectPath: "team/api", iid, title: `MR ${iid}`, webUrl: "w", state: "opened", author: { name: "S", username: "s" },
  sourceBranch: `b${iid}`, targetBranch: "main", diffRefs: { baseSha: `base${iid}`, headSha: `head${iid}`, startSha: `base${iid}` },
  cloneUrl: "", fetchRef: `refs/merge-requests/${iid}/head`, gitUser: "oauth2", repositoryBytes: bytes,
});

const until = async (ok: () => boolean) => {
  for (let i = 0; i < 100 && !ok(); i++) await new Promise((r) => setTimeout(r, 5));
};

describe("getting the rest of a stack ready", () => {
  it("analyses the given merge requests in the background, one at a time, once each", async () => {
    const analysed: string[] = [];
    let running = 0;
    let most = 0;
    const review = new ReviewMergeRequestUseCase(
      { prepare: async () => "/repo" },
      async (_dir, base) => {
        most = Math.max(most, ++running);
        await new Promise((r) => setTimeout(r, 5));
        running--;
        analysed.push(base);
        return { base, head: "h", symbols: [], nodes: [], edges: [], files: [] } as AnalysisResult;
      },
      { maxRepoBytes: 100 },
    );
    const asked: number[] = [];
    const host = {
      getMergeRequest: async (_p: string, iid: number) => {
        asked.push(iid);
        if (iid === 9) throw new Error("gone");
        return mrOf(iid, iid === 44 ? 1000 : 1); // !44 is too big: left for its own visit to explain
      },
      listDiscussions: async () => [],
      getApprovals: async () => ({ userHasApproved: false, userCanApprove: true, approvedBy: [] }),
    } as unknown as MergeRequestHostPort;

    review.warm(host, "t", "team/api", [43, 9, 44, 41]);
    await until(() => analysed.length === 2);
    expect(analysed).toEqual(["base43", "base41"]);
    expect(most).toBe(1);

    // Opening one of them now finds it ready.
    const opened = await review.open(host, "t", "team/api", 43);
    expect(opened.ready).toBe(true);

    // Asked again soon after (a reload): GitLab isn't asked about them again.
    asked.length = 0;
    review.warm(host, "t", "team/api", [43, 41]);
    await new Promise((r) => setTimeout(r, 20));
    expect(asked).toEqual([]);
    expect(analysed).toHaveLength(2);
  });
});
