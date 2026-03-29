import { NextRequest } from "next/server";

import { resolvePageAccessToken } from "@/lib/facebook-page-token";
import { apiError, apiSuccess } from "@/lib/api-response";
import { toTrimmedString, validateAccessToken, validatePageId } from "@/lib/api-validation";

interface TokenHealthBody {
  pageId?: string;
  pageAccessToken?: string;
}

const GRAPH_BASE = "https://graph.facebook.com/v19.0";

export async function POST(req: NextRequest) {
  const startedAt = Date.now();

  try {
    const body = (await req.json()) as TokenHealthBody;
    const pageId = toTrimmedString(body.pageId);
    const pageAccessToken = toTrimmedString(body.pageAccessToken);

    const pageIdValidation = validatePageId(pageId);
    if (!pageIdValidation.ok) {
      return apiError(400, "Invalid pageId.", {
        code: "VALIDATION_PAGE_ID",
        details: pageIdValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.token-health",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        },
        extra: {
          status: "red",
          connected: false,
          message: "Missing page credentials."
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
          operation: "facebook.token-health",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        },
        extra: {
          status: "red",
          connected: false,
          message: "Invalid page credentials."
        }
      });
    }

    const resolvedToken = await resolvePageAccessToken(pageId, pageAccessToken);

    const params = new URLSearchParams({
      fields: "id,name",
      access_token: resolvedToken.accessToken
    });

    const response = await fetch(`${GRAPH_BASE}/${pageId}?${params.toString()}`, {
      method: "GET",
      cache: "no-store"
    });
    const json = await response.json();

    if (!response.ok) {
      return apiError(200, "Re-authenticate your Page Access Token.", {
        details: json?.error?.message ?? "Unknown Graph API error",
        code: "TOKEN_HEALTH_FAILED",
        retryable: false,
        meta: {
          operation: "facebook.token-health",
          durationMs: Date.now() - startedAt,
          failureClass: "upstream"
        },
        extra: {
          status: "red",
          connected: false,
          message: "Re-authenticate your Page Access Token."
        }
      });
    }

    return apiSuccess({
      status: "green",
      connected: true,
      pageName: json?.name ?? resolvedToken.pageName ?? "Unknown Page",
      message:
        resolvedToken.source === "resolved-from-user-token"
          ? "Connected. Your user token was resolved to the matching Page token."
          : "Connected"
    }, 200, {
      meta: {
        operation: "facebook.token-health",
        durationMs: Date.now() - startedAt
      }
    });
  } catch (error) {
    return apiError(200, "Unable to verify token right now.", {
      details: error instanceof Error ? error.message : "Unknown error",
      code: "TOKEN_HEALTH_UNEXPECTED",
      meta: {
        operation: "facebook.token-health",
        durationMs: Date.now() - startedAt,
        failureClass: "unexpected"
      },
      extra: {
        status: "red",
        connected: false,
        message: "Unable to verify token right now."
      }
    });
  }
}
