import { json } from "@/lib/http";

export async function handleHealth(): Promise<Response> {
  return json({
    status: "healthy",
    version: process.env.APP_VERSION ?? "0.1.0",
    timestamp: new Date().toISOString()
  });
}
