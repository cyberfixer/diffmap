import { runCli } from "./interfaces/cli/index.js";

runCli().catch((err: unknown) => {
  console.error(err);
  process.exit(1);
});
