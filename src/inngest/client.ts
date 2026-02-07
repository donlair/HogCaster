import { Inngest } from "inngest";

export type AppEvents = {
  "broadcast/send": { data: { broadcastId: string } };
  "broadcast/send-batch": { data: { broadcastId: string; batchIndex: number; runKey?: string } };
  "maintenance/purge-expired-data": { data: { triggeredAt: string } };
};

export const inngest = new Inngest({
  id: "hogcaster",
  name: "HogCaster",
  eventKey: process.env.INNGEST_EVENT_KEY,
  isDev: process.env.NODE_ENV !== "production"
});
