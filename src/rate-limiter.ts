import { randomUUID } from "node:crypto";
import { Redis } from "ioredis";
import { config } from "./config/config.js";

const SLACK_RATE_KEY = "webhook-hub:slack-rate";

const ACQUIRE_SCRIPT = `
  local now = tonumber(ARGV[1])
  local window = tonumber(ARGV[2])
  local limit = tonumber(ARGV[3])
  redis.call("ZREMRANGEBYSCORE", KEYS[1], "-inf", now - window)
  local count = redis.call("ZCARD", KEYS[1])

  if count >= limit then
    local oldest = redis.call("ZRANGE", KEYS[1], 0, 0, "WITHSCORES")
    return { 0, tonumber(oldest[2]) + window - now }
  end

  redis.call("ZADD", KEYS[1], now, ARGV[4])
  redis.call("PEXPIRE", KEYS[1], window)
  return { 1, 0 }
`;

const sleep = (milliseconds: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, milliseconds));

export class SlackRateLimiter {
  constructor(private readonly redis: Redis) {}

  async acquire(): Promise<void> {
    const windowMs = config.slackRateWindowSeconds * 1000;

    while (true) {
      const now = Date.now();
      const result = (await this.redis.eval(
        ACQUIRE_SCRIPT,
        1,
        SLACK_RATE_KEY,
        now,
        windowMs,
        config.slackRateLimit,
        randomUUID(),
      )) as [number, number];

      if (result[0] === 1) {
        return;
      }
      await sleep(Math.max(1, result[1]));
    }
  }
}
