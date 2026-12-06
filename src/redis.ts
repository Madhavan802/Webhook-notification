import { Redis } from "ioredis";
import { config } from "./config/config.js";

export function createRedisClient(): Redis {
  return new Redis(config.redisUrl, {
    maxRetriesPerRequest: 2,
    retryStrategy: (attempt) => Math.min(attempt * 500, 5000),
  });
}
