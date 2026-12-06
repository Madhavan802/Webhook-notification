import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { config } from "./config/config.js";
import type { EventStatus, StoredEvent } from "./types.js";

const EVENT_PREFIX = "webhook-hub:event:";
const DELIVERY_PREFIX = "webhook-hub:delivery:";
const EVENT_INDEX = "webhook-hub:events";

const CREATE_EVENT_SCRIPT = `
  local existing = redis.call("GET", KEYS[1])
  if existing then
    return { 0, existing }
  end

  redis.call("SET", KEYS[1], ARGV[1], "EX", ARGV[6])
  redis.call(
    "HSET", KEYS[2],
    "id", ARGV[1],
    "source", "github",
    "eventType", ARGV[2],
    "deliveryId", ARGV[3],
    "payload", ARGV[4],
    "status", "queued",
    "attempts", "0",
    "createdAt", ARGV[5],
    "updatedAt", ARGV[5]
  )
  redis.call("EXPIRE", KEYS[2], ARGV[7])
  redis.call("ZADD", KEYS[3], ARGV[9], ARGV[1])
  redis.call("ZREMRANGEBYSCORE", KEYS[3], "-inf", ARGV[8])
  redis.call("EXPIRE", KEYS[3], ARGV[7])
  return { 1, ARGV[1] }
`;

const UPDATE_STATUS_SCRIPT = `
  if redis.call("EXISTS", KEYS[1]) == 0 then
    return 0
  end

  redis.call(
    "HSET", KEYS[1],
    "status", ARGV[1],
    "attempts", ARGV[2],
    "updatedAt", ARGV[3]
  )
  if ARGV[4] == "" then
    redis.call("HDEL", KEYS[1], "error")
  else
    redis.call("HSET", KEYS[1], "error", ARGV[4])
  end
  return 1
`;

const CLAIM_RETRY_SCRIPT = `
  if redis.call("HGET", KEYS[1], "status") ~= "failed" then
    return 0
  end

  redis.call(
    "HSET", KEYS[1],
    "status", "queued",
    "attempts", ARGV[1],
    "updatedAt", ARGV[2]
  )
  redis.call("HDEL", KEYS[1], "error")
  return 1
`;

export interface CreateEventResult {
  eventId: string;
  duplicate: boolean;
}

export class EventStore {
  constructor(private readonly redis: Redis) {}

  async createOrGet(
    deliveryId: string,
    eventType: string,
    payload: Record<string, unknown>,
  ): Promise<CreateEventResult> {
    const eventId = randomUUID();
    const now = new Date();
    const createdAt = now.toISOString();
    const cutoff = now.getTime() - config.eventTtlSeconds * 1000;
    const result = (await this.redis.eval(
      CREATE_EVENT_SCRIPT,
      3,
      `${DELIVERY_PREFIX}${deliveryId}`,
      `${EVENT_PREFIX}${eventId}`,
      EVENT_INDEX,
      eventId,
      eventType,
      deliveryId,
      JSON.stringify(payload),
      createdAt,
      config.idempotencyTtlSeconds,
      config.eventTtlSeconds,
      cutoff,
      now.getTime(),
    )) as [number, string];

    const [created, storedEventId] = result;
    if (typeof created !== "number" || typeof storedEventId !== "string") {
      throw new Error("Redis returned an invalid event creation result");
    }

    return { eventId: storedEventId, duplicate: created === 0 };
  }

  async get(eventId: string): Promise<StoredEvent | null> {
    const values = await this.redis.hgetall(`${EVENT_PREFIX}${eventId}`);
    if (Object.keys(values).length === 0) {
      return null;
    }

    return this.deserialize(values);
  }

  async list(limit: number): Promise<StoredEvent[]> {
    const ids = await this.redis.zrevrange(EVENT_INDEX, 0, limit - 1);
    if (ids.length === 0) {
      return [];
    }

    const pipeline = this.redis.pipeline();
    for (const id of ids) {
      pipeline.hgetall(`${EVENT_PREFIX}${id}`);
    }
    const results = await pipeline.exec();

    if (!results) {
      throw new Error("Redis did not return event records");
    }

    return results.flatMap((result) => {
      if (!result) {
        throw new Error("Redis returned an empty event record result");
      }
      const [error, value] = result;
      if (error) {
        throw error;
      }
      const fields = value as Record<string, string>;
      return Object.keys(fields).length > 0 ? [this.deserialize(fields)] : [];
    });
  }

  async updateStatus(
    eventId: string,
    status: EventStatus,
    attempts: number,
    error?: string,
  ): Promise<void> {
    const updated = await this.redis.eval(
      UPDATE_STATUS_SCRIPT,
      1,
      `${EVENT_PREFIX}${eventId}`,
      status,
      attempts,
      new Date().toISOString(),
      error ?? "",
    );
    if (updated !== 1) {
      throw new Error(`Event ${eventId} no longer exists`);
    }
  }

  async claimFailedForRetry(eventId: string, attempts: number): Promise<boolean> {
    const claimed = await this.redis.eval(
      CLAIM_RETRY_SCRIPT,
      1,
      `${EVENT_PREFIX}${eventId}`,
      attempts,
      new Date().toISOString(),
    );
    if (claimed !== 0 && claimed !== 1) {
      throw new Error("Redis returned an invalid retry claim result");
    }
    return claimed === 1;
  }

  private deserialize(fields: Record<string, string>): StoredEvent {
    const required = (key: string): string => {
      const value = fields[key];
      if (value === undefined) {
        throw new Error(`Stored webhook event is missing ${key}`);
      }
      return value;
    };
    const id = required("id");
    const eventType = required("eventType");
    const deliveryId = required("deliveryId");
    const payload: unknown = JSON.parse(required("payload"));
    const status = required("status");
    const attempts = Number(required("attempts"));
    const createdAt = required("createdAt");
    const updatedAt = required("updatedAt");

    if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
      throw new Error("Stored webhook event payload is not a JSON object");
    }
    if (!["queued", "processing", "retrying", "success", "failed"].includes(status)) {
      throw new Error("Stored webhook event has an invalid status");
    }
    if (!Number.isInteger(attempts) || attempts < 0) {
      throw new Error("Stored webhook event has an invalid attempt count");
    }

    return {
      id,
      source: "github",
      eventType,
      deliveryId,
      payload: payload as Record<string, unknown>,
      status: status as EventStatus,
      attempts,
      createdAt,
      updatedAt,
      ...(fields.error ? { error: fields.error } : {}),
    };
  }
}
