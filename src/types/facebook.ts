export type TokenStatus = "green" | "red" | "unknown";

export interface FacebookPost {
  id: string;
  message?: string;
  full_picture?: string;
  created_time?: string;
  likes?: { summary: { total_count: number } };
  comments?: { summary: { total_count: number } };
}

export interface ScrapedContent {
  title: string;
  imageUrl: string;
  imageUrls?: string[];
  description: string;
  sourceUrl: string;
}

export interface PublishPayload {
  pageId: string;
  pageAccessToken: string;
  message: string;
  imageUrl?: string;
  imageUrls?: string[];
  videoUrl?: string;
  scheduledAt?: string;
}

export type ApiFailureClass = "validation" | "upstream" | "unexpected";

export interface ApiMeta {
  operation?: string;
  durationMs?: number;
  failureClass?: ApiFailureClass;
}

export interface ApiErrorResponse {
  ok: false;
  error: string;
  details?: string;
  code?: string;
  retryable?: boolean;
  meta?: ApiMeta;
  message?: string;
  hint?: string;
}

export type ApiSuccessResponse<T extends Record<string, unknown>> = {
  ok: true;
  meta?: ApiMeta;
} & T;

export type ApiRouteResponse<T extends Record<string, unknown>> = ApiSuccessResponse<T> | ApiErrorResponse;
