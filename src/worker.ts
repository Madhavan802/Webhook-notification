import { Worker, type Job } from "bullmq";
import { Redis } from "ioredis";
import { config } from "./config/config.js";
import { EventStore } from "./event-store.js";
import { SlackRateLimiter } from "./rate-limiter.js";
import { QUEUE_NAME } from "./queue.js";
import { sendSlackNotification } from "./slack-notifier.js";
import type { WebhookJob } from "./types.js";

const connection = new Redis(config.redisUrl, {
  maxRetriesPerRequest: null,
  retryStrategy: (attempt) => Math.min(attempt * 500, 5000),
});
const storeRedis = new Redis(config.redisUrl, {
  maxRetriesPerRequest: 2,
  retryStrategy: (attempt) => Math.min(attempt * 500, 5000),
});
const store = new EventStore(storeRedis);
const rateLimiter = new SlackRateLimiter(storeRedis);

const worker = new Worker<WebhookJob>(
  QUEUE_NAME,
  async (job: Job<WebhookJob>) => {
    const attempt = (job.data.attemptOffset ?? 0) + job.attemptsMade + 1;
    try {
      const event = await store.get(job.data.eventId);
      if (!event) {
        throw new Error("Webhook event record is missing");
      }
      await store.updateStatus(event.id, "processing", attempt);
      await rateLimiter.acquire();
      await sendSlackNotification(event);
      await store.updateStatus(event.id, "success", attempt);
    } catch (error) {
      const isFinalAttempt = attempt >= (job.opts.attempts ?? 1);
      const safeError = error instanceof Error ? error.message : "Unknown notification error";
      try {
        await store.updateStatus(
          job.data.eventId,
          isFinalAttempt ? "failed" : "retrying",
          attempt,
          safeError,
        );
      } catch (storeError) {
        workerLogger.error({ err: storeError, eventId: job.data.eventId }, "Could not update event status");
      }
      throw error;
    }
  },
  { connection, concurrency: config.workerConcurrency },
);

const workerLogger = {
  error: (context: Record<string, unknown>, message: string): void => {
    console.error(JSON.stringify({ level: "error", ...context, message }));
  },
};

worker.on("failed", (job, error) => {
  workerLogger.error(
    { eventId: job?.data.eventId, err: error.message },
    "Webhook notification job failed",
  );
});
worker.on("error", (error) => {
  workerLogger.error({ err: error.message }, "Worker error");
});

await worker.waitUntilReady();
console.log(`Webhook worker ready with concurrency ${config.workerConcurrency}`);

let shuttingDown = false;
async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) {
    return;
  }
  shuttingDown = true;
  console.log(`Received ${signal}; closing webhook worker`);
  await worker.close();
  await Promise.all([connection.quit(), storeRedis.quit()]);
}

process.once("SIGINT", () => void shutdown("SIGINT"));
process.once("SIGTERM", () => void shutdown("SIGTERM"));
