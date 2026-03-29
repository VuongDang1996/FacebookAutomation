import { NextRequest } from "next/server";

import { resolvePageAccessToken } from "@/lib/facebook-page-token";
import { apiError, apiSuccess } from "@/lib/api-response";
import { toTrimmedString, validateAccessToken, validatePageId } from "@/lib/api-validation";

interface FetchBody {
  pageId?: string;
  pageAccessToken?: string;
}

const GRAPH_BASE = "https://graph.facebook.com/v19.0";

export async function POST(req: NextRequest) {
  const startedAt = Date.now();

  try {
    const body = (await req.json()) as FetchBody;
    const pageId = toTrimmedString(body.pageId);
    const pageAccessToken = toTrimmedString(body.pageAccessToken);

    const pageIdValidation = validatePageId(pageId);
    if (!pageIdValidation.ok) {
      return apiError(400, "Invalid pageId.", {
        code: "VALIDATION_PAGE_ID",
        details: pageIdValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.fetch",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const tokenValidation = validateAccessToken(pageAccessToken);
    if (!tokenValidation.ok) {
      return apiError(400, "Invalid access token.", {
        code: "VALIDATION_TOKEN",
        details: tokenValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.fetch",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const resolvedToken = await resolvePageAccessToken(pageId, pageAccessToken);

    const params = new URLSearchParams({
      fields: "message,full_picture,created_time,likes.summary(true),comments.summary(true)",
      access_token: resolvedToken.accessToken
    });

    const url = `${GRAPH_BASE}/${pageId}/posts?${params.toString()}`;
    const response = await fetch(url, {
      method: "GET",
      cache: "no-store"
    });

    const json = await response.json();

    if (!response.ok) {
      return apiError(response.status, "Failed to fetch Facebook posts.", {
        details: json?.error?.message ?? "Unknown Graph API error",
        code: "GRAPH_FETCH_FAILED",
        retryable: response.status >= 500 || response.status === 429,
        meta: {
          operation: "facebook.fetch",
          durationMs: Date.now() - startedAt,
          failureClass: "upstream"
        }
      });
    }

    return apiSuccess({
      posts: json?.data ?? []
    }, 200, {
      meta: {
        operation: "facebook.fetch",
        durationMs: Date.now() - startedAt
      }
    });
  } catch (error) {
    return apiError(500, "Unexpected server error while fetching posts.", {
      details: error instanceof Error ? error.message : "Unknown error",
      code: "FETCH_UNEXPECTED",
      meta: {
        operation: "facebook.fetch",
        durationMs: Date.now() - startedAt,
        failureClass: "unexpected"
      }
    });
  }
}
