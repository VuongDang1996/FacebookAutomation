import { chromium } from "playwright";
import { NextRequest } from "next/server";

import { apiError, apiSuccess } from "@/lib/api-response";
import { isValidHttpUrl, toTrimmedString } from "@/lib/api-validation";

interface ScrapePayload {
  url?: string;
}

export async function POST(req: NextRequest) {
  let browser;
  const startedAt = Date.now();

  try {
    const body = (await req.json()) as ScrapePayload;
    const inputUrl = toTrimmedString(body.url);

    if (!inputUrl) {
      return apiError(400, "A target URL is required.", {
        code: "VALIDATION_URL",
        retryable: false,
        meta: {
          operation: "scrape.url",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    if (inputUrl.length > 2000) {
      return apiError(400, "URL is too long.", {
        code: "VALIDATION_URL",
        details: "URL length must be 2000 characters or less.",
        retryable: false,
        meta: {
          operation: "scrape.url",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    if (!isValidHttpUrl(inputUrl)) {
      return apiError(400, "Invalid URL. Use a full http/https link.", {
        code: "VALIDATION_URL",
        retryable: false,
        meta: {
          operation: "scrape.url",
          durationMs: Date.now() - startedAt,
          failureClass: "validation"
        }
      });
    }

    const target = new URL(inputUrl);

    browser = await chromium.launch({ headless: true });
    const page = await browser.newPage();
    await page.goto(target.toString(), { waitUntil: "domcontentloaded", timeout: 45_000 });

    const data = await page.evaluate(() => {
      const toAbsoluteUrl = (value: string) => {
        try {
          return new URL(value, document.baseURI).toString();
        } catch {
          return "";
        }
      };

      const imageSet = new Set<string>();

      const addImageCandidate = (value: string | null | undefined) => {
        const raw = (value ?? "").trim();
        if (!raw) {
          return;
        }

        const normalized = toAbsoluteUrl(raw);
        if (!normalized) {
          return;
        }

        const lowered = normalized.toLowerCase();
        if (!/^https?:\/\//.test(lowered)) {
          return;
        }

        imageSet.add(normalized);
      };

      const addFromSrcSet = (value: string | null | undefined) => {
        if (!value) {
          return;
        }

        value
          .split(",")
          .map((part) => part.trim().split(/\s+/)[0])
          .forEach((candidate) => addImageCandidate(candidate));
      };

      const title = document.querySelector("meta[property='og:title']")?.getAttribute("content") || document.title || "";
      addImageCandidate(document.querySelector("meta[property='og:image']")?.getAttribute("content"));
      addImageCandidate(document.querySelector("meta[name='twitter:image']")?.getAttribute("content"));

      document.querySelectorAll("img").forEach((img) => {
        addImageCandidate(img.getAttribute("src"));
        addImageCandidate((img as HTMLImageElement).currentSrc);
        addFromSrcSet(img.getAttribute("srcset"));
      });

      document.querySelectorAll("source").forEach((source) => {
        addFromSrcSet(source.getAttribute("srcset"));
      });

      const imageUrls = Array.from(imageSet).slice(0, 24);
      const description =
        document.querySelector("meta[property='og:description']")?.getAttribute("content") ||
        document.querySelector("meta[name='description']")?.getAttribute("content") ||
        document.querySelector("article p, main p, p")?.textContent ||
        "";

      return {
        title: title.trim(),
        imageUrl: imageUrls[0] ?? "",
        imageUrls,
        description: description.trim().slice(0, 350)
      };
    });

    return apiSuccess({
      sourceUrl: target.toString(),
      ...data
    }, 200, {
      meta: {
        operation: "scrape.url",
        durationMs: Date.now() - startedAt
      }
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown scraping error";

    return apiError(500, "We could not scrape this URL right now.", {
      details: message,
      code: "SCRAPE_UNEXPECTED",
      meta: {
        operation: "scrape.url",
        durationMs: Date.now() - startedAt,
        failureClass: "unexpected"
      },
      extra: {
        hint: "We couldn't extract an image from this link. You can upload one manually below."
      }
    });
  } finally {
    await browser?.close();
  }
}
