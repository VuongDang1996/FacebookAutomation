interface ApiLogEvent {
  ok: boolean;
  status: number;
  code?: string;
  error?: string;
  details?: string;
  retryable?: boolean;
  meta?: {
    operation?: string;
    durationMs?: number;
    failureClass?: string;
  };
}

export function logApiEvent(event: ApiLogEvent) {
  const payload = {
    at: new Date().toISOString(),
    ...event
  };

  if (event.ok) {
    console.info("[api]", JSON.stringify(payload));
    return;
  }

  const isUnexpected = event.meta?.failureClass === "unexpected" || event.status >= 500;
  if (isUnexpected) {
    console.error("[api]", JSON.stringify(payload));
    return;
  }

  console.warn("[api]", JSON.stringify(payload));
}
