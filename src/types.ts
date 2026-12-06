export type EventStatus =
  | "queued"
  | "processing"
  | "retrying"
  | "success"
  | "failed";

export interface StoredEvent {
  id: string;
  source: "github";
  eventType: string;
  deliveryId: string;
  payload: Record<string, unknown>;
  status: EventStatus;
  attempts: number;
  createdAt: string;
  updatedAt: string;
  error?: string;
}

export interface WebhookJob {
  eventId: string;
  attemptOffset?: number;
}
