import { appHandler } from "@/routes";

const port = Number(process.env.PORT ?? 3000);

Bun.serve({
  port,
  fetch: appHandler
});

console.log(`HogCaster listening on :${port}`);
