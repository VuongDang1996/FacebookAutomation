import { NextRequest } from "next/server";

import { listPagesForToken } from "@/lib/facebook-page-token";
import { apiError, apiSuccess } from "@/lib/api-response";
import { toTrimmedString, validateAccessToken } from "@/lib/api-validation";

interface PagesBody {
  pageAccessToken?: string;
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();

  try {
    const body = (await req.json()) as PagesBody;
    const pageAccessToken = toTrimmedString(body.pageAccessToken);

    const tokenValidation = validateAccessToken(pageAccessToken);
    if (!tokenValidation.ok) {
      return apiError(400, "Invalid access token.", {
        code: "VALIDATION_TOKEN",
        details: tokenValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.pages",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const pages = await listPagesForToken(pageAccessToken);

    if (pages.length === 0) {
      return apiError(404, "No pages were found for this token.", {
        details: "Make sure the token belongs to a user with page access, or use a direct Page token.",
        code: "PAGES_NOT_FOUND",
        retryable: false,
        meta: {
          operation: "facebook.pages",
          durationMs: Date.now() - startedAt,
          failureClass: "upstream"
        }
      });
    }

    return apiSuccess({ pages }, 200, {
      meta: {
        operation: "facebook.pages",
        durationMs: Date.now() - startedAt
      }
    });
  } catch (error) {
    return apiError(500, "Unable to load Facebook pages right now.", {
      details: error instanceof Error ? error.message : "Unknown error",
      code: "PAGES_UNEXPECTED",
      meta: {
        operation: "facebook.pages",
        durationMs: Date.now() - startedAt,
        failureClass: "unexpected"
      }
    });
  }
}