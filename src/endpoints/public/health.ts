import { getEnv } from "../../lib/config";
import { json } from "../../lib/http";

export async function handleHealth(): Promise<Response> {
  const env = getEnv();
  return json({
    status: "healthy",
    version: env.APP_VERSION,
    timestamp: new Date().toISOString()
  });
}
