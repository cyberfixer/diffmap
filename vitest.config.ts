import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // .claude/ holds working copies of the repo made by Claude Code's agents: not this repo's tests.
    exclude: ["**/node_modules/**", "**/dist/**", ".claude/**"],
  },
});
