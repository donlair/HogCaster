import { config as loadEnv } from "dotenv";

loadEnv({ path: ".env" });
loadEnv({ path: ".env.local", override: true });

import { appHandler } from "@/routes";

const port = Number(process.env.PORT ?? 3000);

Bun.serve({
  port,
  fetch: appHandler
});

console.log(`HogCaster listening on :${port}`);
