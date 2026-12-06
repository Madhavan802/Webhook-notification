import { config } from "./config/config.js";
import type { StoredEvent } from "./types.js";

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(record: JsonRecord, key: string): string | undefined {
  const value = record[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function safeText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/@/g, "@\u200b");
}

function buildMessage(event: StoredEvent): string {
  const payload = event.payload;
  const repository = isRecord(payload.repository) ? payload.repository : {};
  const sender = isRecord(payload.sender) ? payload.sender : {};
  const repositoryName = field(repository, "full_name") ?? "unknown repository";
  const senderName = field(sender, "login");
  const action = field(payload, "action");
  const ref = field(payload, "ref");
  const commits = Array.isArray(payload.commits) ? payload.commits : [];

  const details = [
    `GitHub ${event.eventType}${action ? ` (${action})` : ""}`,
    `Repository: ${repositoryName}`,
    ...(senderName ? [`Sender: ${senderName}`] : []),
    ...(ref ? [`Ref: ${ref}`] : []),
    ...(commits.length > 0 ? [`Commits: ${commits.length}`] : []),
  ];

  const compare = field(payload, "compare");
  if (compare) {
    details.push(`Compare: ${compare}`);
  }

  return details.map(safeText).join("\n");
}

export async function sendSlackNotification(event: StoredEvent): Promise<void> {
  let response: Response;
  try {
    response = await fetch(config.slackWebhookUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: buildMessage(event) }),
      signal: AbortSignal.timeout(config.slackTimeoutMs),
    });
  } catch {
    throw new Error("Network error while contacting Slack");
  }

  if (!response.ok) {
    throw new Error(`Slack responded with HTTP ${response.status}`);
  }
}
