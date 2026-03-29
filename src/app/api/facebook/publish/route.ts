import { NextRequest } from "next/server";

import { resolvePageAccessToken } from "@/lib/facebook-page-token";
import { apiError, apiSuccess } from "@/lib/api-response";
import {
  parseScheduledUnix,
  toTrimmedString,
  validateAccessToken,
  validateMessageContent,
  validateOptionalImageUrl,
  validateOptionalVideoUrl,
  validatePageId
} from "@/lib/api-validation";

interface PublishBody {
  pageId?: string;
  pageAccessToken?: string;
  message?: string;
  imageUrl?: string;
  imageUrls?: string[];
  videoUrl?: string;
  scheduledAt?: string;
  imageFile?: File | null;
  videoFile?: File | null;
}

const GRAPH_BASE = "https://graph.facebook.com/v19.0";

function getString(value: FormDataEntryValue | null) {
  return typeof value === "string" ? value : undefined;
}

export async function POST(req: NextRequest) {
  const startedAt = Date.now();

  try {
    const contentType = req.headers.get("content-type") ?? "";
    let body: PublishBody;

    if (contentType.includes("multipart/form-data")) {
      const formData = await req.formData();
      const imageCandidate = formData.get("imageFile");
      const videoCandidate = formData.get("videoFile");

      body = {
        pageId: getString(formData.get("pageId")),
        pageAccessToken: getString(formData.get("pageAccessToken")),
        message: getString(formData.get("message")),
        imageUrl: getString(formData.get("imageUrl")),
        videoUrl: getString(formData.get("videoUrl")),
        scheduledAt: getString(formData.get("scheduledAt")),
        imageFile: imageCandidate instanceof File && imageCandidate.size > 0 ? imageCandidate : null,
        videoFile: videoCandidate instanceof File && videoCandidate.size > 0 ? videoCandidate : null
      };
    } else {
      body = (await req.json()) as PublishBody;
    }

    const pageId = toTrimmedString(body.pageId);
    const pageAccessToken = toTrimmedString(body.pageAccessToken);
    const message = toTrimmedString(body.message);
    const imageUrl = toTrimmedString(body.imageUrl);
    const videoUrl = toTrimmedString(body.videoUrl);
    const scheduledAt = toTrimmedString(body.scheduledAt);
    const imageUrls = Array.isArray(body.imageUrls)
      ? body.imageUrls.map((value) => toTrimmedString(value)).filter(Boolean)
      : [];

    const pageIdValidation = validatePageId(pageId);
    if (!pageIdValidation.ok) {
      return apiError(400, "Invalid pageId.", {
        code: "VALIDATION_PAGE_ID",
        details: pageIdValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.publish",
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
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const messageValidation = validateMessageContent(message);
    if (!messageValidation.ok) {
      return apiError(400, "Invalid post message.", {
        code: "VALIDATION_MESSAGE",
        details: messageValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const imageUrlValidation = validateOptionalImageUrl(imageUrl);
    if (!imageUrlValidation.ok) {
      return apiError(400, "Invalid image URL.", {
        code: "VALIDATION_IMAGE_URL",
        details: imageUrlValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const videoUrlValidation = validateOptionalVideoUrl(videoUrl);
    if (!videoUrlValidation.ok) {
      return apiError(400, "Invalid video URL.", {
        code: "VALIDATION_VIDEO_URL",
        details: videoUrlValidation.reason,
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const dedupedImageUrls = Array.from(new Set(imageUrls));
    for (const candidate of dedupedImageUrls) {
      const candidateValidation = validateOptionalImageUrl(candidate);
      if (!candidateValidation.ok) {
        return apiError(400, "Invalid image URL in imageUrls.", {
          code: "VALIDATION_IMAGE_URL",
          details: candidateValidation.reason,
          retryable: false,
          meta: {
            operation: "facebook.publish",
            durationMs: Date.now() - startedAt,
            failureClass: "validation"
          }
        });
      }
    }

    if (dedupedImageUrls.length > 10) {
      return apiError(400, "Too many images selected.", {
        code: "VALIDATION_IMAGE_URL",
        details: "You can publish up to 10 images in one post.",
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const hasVideoFile = body.videoFile instanceof File;
    const hasAnyVideo = hasVideoFile || Boolean(videoUrl);
    const hasAnyImageMedia = Boolean(body.imageFile instanceof File) || Boolean(imageUrl) || dedupedImageUrls.length > 0;

    if (hasAnyVideo && hasAnyImageMedia) {
      return apiError(400, "Choose either images or a video, not both.", {
        code: "VALIDATION_MEDIA_CONFLICT",
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const scheduled = parseScheduledUnix(scheduledAt || undefined);
    if (!scheduled.ok) {
      return apiError(400, "Invalid schedule time.", {
        details: scheduled.reason,
        code: "VALIDATION_SCHEDULE",
        retryable: false,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const hasImageFile = body.imageFile instanceof File;
    const multiImageUrls = dedupedImageUrls.length > 0 ? dedupedImageUrls : imageUrl ? [imageUrl] : [];
    const targetPath = hasAnyVideo ? "videos" : hasImageFile || imageUrl ? "photos" : "feed";
    const endpoint = `${GRAPH_BASE}/${pageId}/${targetPath}`;
    const resolvedToken = await resolvePageAccessToken(pageId, pageAccessToken);
    const scheduledUnix = scheduled.unix;

    let response: Response;

    if (hasVideoFile) {
      const uploadedVideo = body.videoFile as File;
      const payload = new FormData();
      payload.append("access_token", resolvedToken.accessToken);
      payload.append("source", uploadedVideo, uploadedVideo.name);
      payload.append("description", message);

      if (scheduledUnix) {
        payload.append("scheduled_publish_time", String(scheduledUnix));
        payload.append("published", "false");
      }

      response = await fetch(endpoint, {
        method: "POST",
        body: payload,
        cache: "no-store"
      });
    } else if (videoUrl) {
      const payloadObj: Record<string, string> = {
        access_token: resolvedToken.accessToken,
        file_url: videoUrl,
        description: message
      };

      if (scheduledUnix) {
        payloadObj.scheduled_publish_time = String(scheduledUnix);
        payloadObj.published = "false";
      }

      const payload = new URLSearchParams(payloadObj);

      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: payload.toString(),
        cache: "no-store"
      });
    } else if (hasImageFile) {
      const uploadedFile = body.imageFile as File;
      const payload = new FormData();
      payload.append("access_token", resolvedToken.accessToken);
      payload.append("source", uploadedFile, uploadedFile.name);
      payload.append("caption", message);

      if (scheduledUnix) {
        payload.append("scheduled_publish_time", String(scheduledUnix));
        payload.append("published", "false");
      }

      response = await fetch(endpoint, {
        method: "POST",
        body: payload,
        cache: "no-store"
      });
    } else if (multiImageUrls.length > 1) {
      const uploadedPhotoIds: string[] = [];

      for (let i = 0; i < multiImageUrls.length; i += 1) {
        const candidateUrl = multiImageUrls[i];
        const uploadPayload = new URLSearchParams({
          access_token: resolvedToken.accessToken,
          url: candidateUrl,
          published: "false"
        });

        const uploadResponse = await fetch(`${GRAPH_BASE}/${pageId}/photos`, {
          method: "POST",
          headers: {
            "Content-Type": "application/x-www-form-urlencoded"
          },
          body: uploadPayload.toString(),
          cache: "no-store"
        });

        const uploadJson = await uploadResponse.json();
        if (!uploadResponse.ok || !uploadJson?.id) {
          return apiError(uploadResponse.status || 500, `Failed to attach image ${i + 1}.`, {
            details: uploadJson?.error?.message ?? "Unknown Graph API error",
            code: "GRAPH_PUBLISH_FAILED",
            retryable: uploadResponse.status >= 500 || uploadResponse.status === 429,
            meta: {
              operation: "facebook.publish",
              durationMs: Date.now() - startedAt,
              failureClass: "upstream"
            }
          });
        }

        uploadedPhotoIds.push(uploadJson.id);
      }

      const feedPayload = new URLSearchParams({
        access_token: resolvedToken.accessToken,
        message
      });

      uploadedPhotoIds.forEach((photoId, index) => {
        feedPayload.append(`attached_media[${index}]`, JSON.stringify({ media_fbid: photoId }));
      });

      if (scheduledUnix) {
        feedPayload.append("scheduled_publish_time", String(scheduledUnix));
        feedPayload.append("published", "false");
      }

      response = await fetch(`${GRAPH_BASE}/${pageId}/feed`, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: feedPayload.toString(),
        cache: "no-store"
      });
    } else {
      const singleImageUrl = multiImageUrls[0] ?? "";
      const payloadObj: Record<string, string> = {
        access_token: resolvedToken.accessToken,
        ...(singleImageUrl ? { url: singleImageUrl, caption: message } : { message })
      };

      if (scheduledUnix) {
        payloadObj.scheduled_publish_time = String(scheduledUnix);
        payloadObj.published = "false";
      }

      const payload = new URLSearchParams(payloadObj);

      response = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/x-www-form-urlencoded"
        },
        body: payload.toString(),
        cache: "no-store"
      });
    }

    const json = await response.json();

    if (!response.ok) {
      return apiError(response.status, "Facebook rejected the publish request.", {
        details: json?.error?.message ?? "Unknown Graph API error",
        code: "GRAPH_PUBLISH_FAILED",
        retryable: response.status >= 500 || response.status === 429,
        meta: {
          operation: "facebook.publish",
          durationMs: Date.now() - startedAt,
          failureClass: "upstream"
        }
      });
    }

    return apiSuccess({
      success: true,
      result: json
    }, 200, {
      meta: {
        operation: "facebook.publish",
        durationMs: Date.now() - startedAt
      }
    });
  } catch (error) {
    return apiError(500, "Unexpected server error while publishing.", {
      details: error instanceof Error ? error.message : "Unknown error",
      code: "PUBLISH_UNEXPECTED",
      meta: {
        operation: "facebook.publish",
        durationMs: Date.now() - startedAt,
        failureClass: "unexpected"
      }
    });
  }
}
