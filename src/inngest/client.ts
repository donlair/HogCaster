import { Inngest } from "inngest";
import { getEnv } from "../lib/config";

export type AppEvents = {
  "broadcast/send": { data: { broadcastId: string } };
  "broadcast/send-batch": { data: { broadcastId: string; batchIndex: number; runKey?: string } };
  "maintenance/purge-expired-data": { data: { triggeredAt: string } };
};

const env = getEnv();

export const inngest = new Inngest({
  id: "hogcaster",
  name: "HogCaster",
  eventKey: env.INNGEST_EVENT_KEY,
  isDev: env.NODE_ENV !== "production"
});
