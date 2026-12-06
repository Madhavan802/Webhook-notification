import { Queue } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config/config.js";
import type { WebhookJob } from "./types.js";

export const QUEUE_NAME = "webhook-notifications";

export function createQueue(): Queue<WebhookJob> {
  const connection = new Redis(config.redisUrl, {
    maxRetriesPerRequest: null,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5000),
  });

  return new Queue<WebhookJob>(QUEUE_NAME, {
    connection,
    defaultJobOptions: {
      attempts: 4,
      backoff: { type: "exponential", delay: 1000 },
      removeOnComplete: 1000,
      removeOnFail: 5000,
    },
  });
}
