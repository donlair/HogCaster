import { appHandler } from "./routes";
import { getEnv } from "./lib/config";
import { startNodeServer } from "./lib/node-server";

const { PORT } = getEnv();

await startNodeServer({
  port: PORT,
  handler: appHandler
});

console.log(`HogCaster listening on :${PORT}`);
