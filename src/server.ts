import { ReviewMergeRequestUseCase } from "./application/use-cases/review-merge-request.js";
import { GitLabClient } from "./infrastructure/gitlab/gitlab-client.js";
import { GitLabOAuth } from "./infrastructure/gitlab/gitlab-oauth.js";
import { GitRepoCache } from "./infrastructure/git/git-repo-cache.js";
import { loadLanguageSupport } from "./infrastructure/language-support.js";
import { FileViewedStore } from "./infrastructure/storage/file-viewed-store.js";
import { WorkerAnalyzer } from "./infrastructure/worker/worker-analyzer.js";
import { configFromEnv } from "./interfaces/server/config.js";
import { formatBytes } from "./application/ports/merge-request.port.js";
import { createApp } from "./interfaces/server/server.js";
import { SessionStore } from "./interfaces/server/sessions.js";

/** Entry point of the diffmap web service for one GitLab (GITLAB_URL). */
let config;
try {
  config = configFromEnv();
} catch (err) {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
}

// Sign-ins are kept in memory: a restart signs everyone out.
const sessions = new SessionStore();
const analyzer = new WorkerAnalyzer(config.analysisWorkers, config.analysisMemoryMb);
setInterval(() => sessions.sweep(), 3600_000).unref();

const repos = new GitRepoCache(config.cacheDir, { maxBytes: config.cacheMaxBytes, maxRepoBytes: config.maxRepoBytes });

const app = createApp({
  config,
  sessions,
  // Full mode: sign in through a GitLab OAuth application. View mode: none
  // (people sign in with their own read-only token; no comments or approvals).
  oauth:
    config.mode !== "full"
      ? undefined
      : new GitLabOAuth({
          gitlabUrl: config.hostUrl,
          clientId: config.clientId,
          clientSecret: config.clientSecret,
          redirectUri: `${config.publicUrl}/auth/callback`,
        }),
  hostFor: (token) => new GitLabClient(config.hostUrl, token, fetch, { name: config.indexJob, artifact: config.indexArtifact }),
  review: new ReviewMergeRequestUseCase(repos, (gitDir, base, head, index) => analyzer.analyze(gitDir, base, head, index), {
    maxRepoBytes: config.maxRepoBytes,
  }),
  workers: () => analyzer.load(),
  storage: () => repos.usage(),
  viewed: new FileViewedStore(`${config.dataDir}/viewed.json`),
  highlighters: (await loadLanguageSupport()).highlighters,
});

app.listen(config.port, () => {
  const mode = config.mode === "full" ? "full (GitLab sign-in, comments, approvals)" : "view-only (personal access tokens)";
  const limit = Number.isFinite(config.maxRepoBytes) ? `projects up to ${formatBytes(config.maxRepoBytes)}` : "no project size limit";
  console.log(`diffmap service on port ${config.port}, ${mode}, GitLab ${config.hostUrl}, ${limit}, public at ${config.publicUrl}`);
});
