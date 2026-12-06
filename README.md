# Webhook Notification Hub

A TypeScript service that verifies GitHub webhooks, stores and queues events in Redis, then delivers concise notifications to Slack. It includes delivery idempotency, a distributed sliding-window rate limiter, retry handling, an authenticated event API, and a live dashboard.

## Requirements

- Node.js 20 or newer
- Redis 6 or newer
- A GitHub webhook secret
- A Slack incoming webhook URL

## Setup

```powershell
npm install
Copy-Item .env.example .env
```

Set `GITHUB_WEBHOOK_SECRET` and `SLACK_WEBHOOK_URL` in `.env`. Generate a dashboard token with:

```powershell
node -e "console.log(require('node:crypto').randomBytes(32).toString('hex'))"
```

Use the generated value for `DASHBOARD_API_TOKEN`. Redis defaults to `redis://localhost:6379/0`.

## Run

Start Redis, then start the API and worker in separate terminals:

```powershell
npm run dev
npm run dev:worker
```

For a compiled deployment:

```powershell
npm run build
npm start
npm run start:worker
```

The dashboard is at `http://localhost:3000`. It prompts for the dashboard token and keeps it in the browser's session storage. The production server should be exposed behind HTTPS.

## GitHub webhook

Configure a repository webhook with:

- **Payload URL:** `https://your-host/webhook/github`
- **Content type:** `application/json`
- **Secret:** the value of `GITHUB_WEBHOOK_SECRET`
- **Events:** choose the GitHub events to forward (for example, Push)

The endpoint verifies `X-Hub-Signature-256` against the exact raw request body before storing or queueing an event. `X-GitHub-Delivery` is used as the idempotency key.

## HTTP API

| Method | Path | Description |
| --- | --- | --- |
| `GET` | `/` | Event dashboard |
| `POST` | `/webhook/github` | Receive a signed GitHub webhook |
| `GET` | `/health` | Redis health status |
| `GET` | `/api/events` | List recent events (requires dashboard token) |
| `GET` | `/api/events/:eventId` | Get event details (requires dashboard token) |
| `POST` | `/api/events/:eventId/retry` | Retry a failed event (requires dashboard token) |

Use `Authorization: Bearer <DASHBOARD_API_TOKEN>` for the event API. The list endpoint accepts an optional `limit` from 1 to 100.

## Configuration

| Variable | Default | Description |
| --- | --- | --- |
| `PORT` | `3000` | HTTP server port |
| `REDIS_URL` | `redis://localhost:6379/0` | Redis connection URL |
| `GITHUB_WEBHOOK_SECRET` | — | GitHub webhook signing secret |
| `SLACK_WEBHOOK_URL` | — | HTTPS Slack incoming webhook URL |
| `DASHBOARD_API_TOKEN` | — | Dashboard/API bearer token (at least 32 characters) |
| `EVENT_TTL_SECONDS` | `2592000` | Event retention period |
| `IDEMPOTENCY_TTL_SECONDS` | `86400` | Delivery-idempotency retention period |
| `SLACK_RATE_LIMIT` | `20` | Maximum Slack calls per rate window |
| `SLACK_RATE_WINDOW_SECONDS` | `60` | Sliding-window duration |
| `SLACK_TIMEOUT_MS` | `10000` | Slack request timeout |
| `WORKER_CONCURRENCY` | `5` | Number of concurrent queue jobs |

The worker retries failed Slack deliveries up to three times after the initial attempt, using exponential backoff. Failed events remain available for manual retry from the dashboard.

## Production notes

- Keep `.env` and all secret values out of source control.
- Run the API and worker as separate supervised processes.
- Use a managed Redis deployment with authentication, persistence, and monitoring.
- Terminate TLS at a trusted reverse proxy and restrict access to the dashboard.
- Event payloads are retained in Redis for `EVENT_TTL_SECONDS`; avoid granting dashboard access to untrusted users.

