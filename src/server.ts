import Fastify from "fastify";
import rawBody from "fastify-raw-body";
import { randomUUID, timingSafeEqual } from "node:crypto";
import { config } from "./config/config.js";
import { dashboardHtml } from "./dashboard.js";
import { EventStore } from "./event-store.js";
import { createQueue } from "./queue.js";
import { createRedisClient } from "./redis.js";
import { verifyGitHubSignature } from "./webhook-security.js";
import type { WebhookJob } from "./types.js";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isAuthorized(authorization: string | string[] | undefined): boolean {
  if (typeof authorization !== "string" || !authorization.startsWith("Bearer ")) {
    return false;
  }
  const received = Buffer.from(authorization.slice("Bearer ".length));
  const expected = Buffer.from(config.dashboardApiToken);
  return received.length === expected.length && timingSafeEqual(received, expected);
}

const redis = createRedisClient();
const eventStore = new EventStore(redis);
const queue = createQueue();
const app = Fastify({ logger: true, bodyLimit: 1_048_576 });

await app.register(rawBody, {
  field: "rawBody",
  global: false,
  encoding: false,
  runFirst: true,
});

app.get("/", async (_request, reply) => {
  return reply.type("text/html; charset=utf-8").send(dashboardHtml);
});

app.get("/health", async (_request, reply) => {
  try {
    await redis.ping();
    return { status: "ok", redis: "connected" };
  } catch (error) {
    app.log.error({ err: error }, "Health check could not reach Redis");
    return reply.code(503).send({ status: "unhealthy", redis: "unavailable" });
  }
});

app.post<{ Reply: { eventId: string; duplicate: boolean } | { error: string } }>(
  "/webhook/github",
  {
    config: { rawBody: true },
  },
  async (request, reply) => {
    const raw = request.rawBody;
    const signature = request.headers["x-hub-signature-256"];
    if (!Buffer.isBuffer(raw) ||
        !verifyGitHubSignature(raw, typeof signature === "string" ? signature : undefined, config.githubWebhookSecret)) {
      request.log.warn("Rejected GitHub webhook with invalid signature");
      return reply.code(403).send({ error: "Invalid webhook signature" });
    }

    const deliveryId = request.headers["x-github-delivery"];
    const eventType = request.headers["x-github-event"];
    if (typeof deliveryId !== "string" || deliveryId.length === 0 || deliveryId.length > 200 ||
        typeof eventType !== "string" || eventType.length === 0 || eventType.length > 100) {
      return reply.code(400).send({ error: "Missing or invalid GitHub delivery headers" });
    }
    if (!isRecord(request.body)) {
      return reply.code(400).send({ error: "Webhook payload must be a JSON object" });
    }

    const result = await eventStore.createOrGet(deliveryId, eventType, request.body);
    try {
      await queue.add(
        "process-webhook",
        { eventId: result.eventId } satisfies WebhookJob,
        { jobId: result.eventId },
      );
    } catch (error) {
      request.log.error({ err: error, eventId: result.eventId }, "Could not enqueue webhook event");
      await eventStore.updateStatus(result.eventId, "failed", 0, "Unable to enqueue event");
      return reply.code(503).send({ error: "Unable to queue webhook event" });
    }

    return reply.code(result.duplicate ? 200 : 202).send(result);
  },
);

app.get<{ Querystring: { limit?: string } }>(
  "/api/events",
  async (request, reply) => {
    if (!isAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const requestedLimit = Number(request.query.limit ?? 50);
    const limit = Number.isFinite(requestedLimit)
      ? Math.min(100, Math.max(1, Math.floor(requestedLimit)))
      : 50;
    return eventStore.list(limit);
  },
);

app.get<{ Params: { eventId: string } }>(
  "/api/events/:eventId",
  async (request, reply) => {
    if (!isAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const event = await eventStore.get(request.params.eventId);
    if (!event) {
      return reply.code(404).send({ error: "Event not found" });
    }
    return event;
  },
);

app.post<{ Params: { eventId: string } }>(
  "/api/events/:eventId/retry",
  async (request, reply) => {
    if (!isAuthorized(request.headers.authorization)) {
      return reply.code(401).send({ error: "Unauthorized" });
    }
    const event = await eventStore.get(request.params.eventId);
    if (!event) {
      return reply.code(404).send({ error: "Event not found" });
    }
    if (event.status !== "failed") {
      return reply.code(409).send({ error: "Only failed events can be retried" });
    }

    const claimed = await eventStore.claimFailedForRetry(event.id, event.attempts);
    if (!claimed) {
      return reply.code(409).send({ error: "Event is already queued or being processed" });
    }
    try {
      await queue.add(
        "retry-webhook",
        { eventId: event.id, attemptOffset: event.attempts } satisfies WebhookJob,
        { jobId: `${event.id}-retry-${randomUUID()}` },
      );
    } catch (error) {
      request.log.error({ err: error, eventId: event.id }, "Could not enqueue manual retry");
      await eventStore.updateStatus(event.id, "failed", event.attempts, "Unable to enqueue retry");
      return reply.code(503).send({ error: "Unable to queue event retry" });
    }
    return reply.code(202).send({ eventId: event.id, status: "queued" });
  },
);

app.addHook("onClose", async () => {
  await Promise.all([queue.close(), redis.quit()]);
});

try {
  await redis.ping();
  await app.listen({ host: "0.0.0.0", port: config.port });
} catch (error) {
  app.log.error({ err: error }, "Could not start webhook notification server");
  await app.close();
  process.exitCode = 1;
}
