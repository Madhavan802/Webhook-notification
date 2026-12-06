import "dotenv/config";
import { z } from "zod";

const configSchema = z.object({
  PORT: z.coerce.number().int().min(1).max(65535).default(3000),
  REDIS_URL: z.string().url().default("redis://localhost:6379/0"),
  GITHUB_WEBHOOK_SECRET: z.string().min(1),
  SLACK_WEBHOOK_URL: z.string().url().refine((value) => value.startsWith("https://"), {
    message: "Slack webhook URL must use HTTPS",
  }),
  DASHBOARD_API_TOKEN: z.string().min(32),
  EVENT_TTL_SECONDS: z.coerce.number().int().min(3600).default(2_592_000),
  IDEMPOTENCY_TTL_SECONDS: z.coerce.number().int().min(60).default(86_400),
  SLACK_RATE_LIMIT: z.coerce.number().int().min(1).default(20),
  SLACK_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).default(60),
  SLACK_TIMEOUT_MS: z.coerce.number().int().min(1000).default(10_000),
  WORKER_CONCURRENCY: z.coerce.number().int().min(1).max(100).default(5),
});

const result = configSchema.safeParse(process.env);

if (!result.success) {
  const issues = result.error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("; ");
  throw new Error(`Invalid environment configuration: ${issues}`);
}

export const config = {
  port: result.data.PORT,
  redisUrl: result.data.REDIS_URL,
  githubWebhookSecret: result.data.GITHUB_WEBHOOK_SECRET,
  slackWebhookUrl: result.data.SLACK_WEBHOOK_URL,
  dashboardApiToken: result.data.DASHBOARD_API_TOKEN,
  eventTtlSeconds: result.data.EVENT_TTL_SECONDS,
  idempotencyTtlSeconds: result.data.IDEMPOTENCY_TTL_SECONDS,
  slackRateLimit: result.data.SLACK_RATE_LIMIT,
  slackRateWindowSeconds: result.data.SLACK_RATE_WINDOW_SECONDS,
  slackTimeoutMs: result.data.SLACK_TIMEOUT_MS,
  workerConcurrency: result.data.WORKER_CONCURRENCY,
} as const;
