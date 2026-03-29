import { NextResponse } from "next/server";
import { logApiEvent } from "@/lib/api-logger";

interface ApiMeta {
  operation?: string;
  durationMs?: number;
  failureClass?: "validation" | "upstream" | "unexpected";
}

interface ApiErrorOptions {
  details?: string;
  code?: string;
  retryable?: boolean;
  meta?: ApiMeta;
  extra?: Record<string, unknown>;
}

interface ApiSuccessOptions {
  meta?: ApiMeta;
}

export function apiSuccess<T extends Record<string, unknown>>(payload: T, status = 200, options: ApiSuccessOptions = {}) {
  logApiEvent({
    ok: true,
    status,
    meta: options.meta
  });

  return NextResponse.json({ ok: true, meta: options.meta, ...payload }, { status });
}

export function apiError(status: number, error: string, options: ApiErrorOptions = {}) {
  const retryable = options.retryable ?? status >= 500;

  logApiEvent({
    ok: false,
    status,
    code: options.code,
    error,
    details: options.details,
    retryable,
    meta: options.meta
  });

  return NextResponse.json(
    {
      ok: false,
      error,
      details: options.details,
      code: options.code ?? "UNKNOWN_ERROR",
      retryable,
      meta: options.meta,
      ...(options.extra ?? {})
    },
    { status }
  );
}
