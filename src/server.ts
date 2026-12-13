import { ReviewMergeRequestUseCase } from "./application/use-cases/review-merge-request.js";
import { GitLabClient } from "./infrastructure/gitlab/gitlab-client.js";
import { GitLabOAuth } from "./infrastructure/gitlab/gitlab-oauth.js";
import { GitRepoCache } from "./infrastructure/git/git-repo-cache.js";
import { loadLanguageSupport } from "./infrastructure/language-support.js";
import { FileViewedStore } from "./infrastructure/storage/file-viewed-store.js";
import { FileReportStore } from "./infrastructure/storage/report-store.js";
import { LogFile } from "./infrastructure/storage/log-file.js";
import { WorkerAnalyzer } from "./infrastructure/worker/worker-analyzer.js";
import { configFromEnv } from "./interfaces/server/config.js";
import { formatBytes } from "./application/ports/merge-request.port.js";
import { createApp } from "./interfaces/server/server.js";
import { SessionStore } from "./interfaces/server/sessions.js";
import { readFileSync } from "node:fs";

/** diffmap's version, from its package.json (one folder up from dist/). */
const VERSION = (() => {
  try {
    return String(JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version ?? "");
  } catch {
    return "";
  }
})();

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

const logFile = new LogFile(`${config.dataDir}/logs/diffmap.log`);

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
  removeCode: (name) => repos.remove(name),
  viewed: new FileViewedStore(`${config.dataDir}/viewed.json`),
  // The log is kept on the data volume, so the dashboard still has it after a restart.
  logStore: logFile,
  reports: new FileReportStore(`${config.dataDir}/link-reports.json`),
  version: VERSION,
  highlighters: (await loadLanguageSupport()).highlighters,
});

app.listen(config.port, () => {
  const mode = config.mode === "full" ? "full (GitLab sign-in, comments, approvals)" : "view-only (personal access tokens)";
  const limit = Number.isFinite(config.maxRepoBytes) ? `projects up to ${formatBytes(config.maxRepoBytes)}` : "no project size limit";
  console.log(`diffmap service on port ${config.port}, ${mode}, GitLab ${config.hostUrl}, ${limit}, public at ${config.publicUrl}`);
});

// On "docker stop" (SIGTERM, passed on by tini) or Ctrl+C: note it, write out the last log lines, then stop.
for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    console.log(`diffmap stopping (${signal})`);
    logFile.append({ at: Date.now(), text: `diffmap stopping (${signal})` });
    app.close();
    void logFile.close().finally(() => process.exit(0));
    setTimeout(() => process.exit(0), 2000).unref();
  });
}
