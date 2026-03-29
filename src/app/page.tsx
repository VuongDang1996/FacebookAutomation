"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AlertCircle, Copy, Loader2, Moon, RefreshCcw, Sparkles, Sun, Wand2 } from "lucide-react";

import { FacebookPreview } from "@/components/dashboard/facebook-preview";
import { ScrapeSkeleton } from "@/components/dashboard/scrape-skeleton";
import { TokenHealthIndicator } from "@/components/dashboard/token-health-indicator";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Toaster } from "@/components/ui/toast";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/hooks/use-toast";
import { validateOptionalVideoUrl } from "@/lib/api-validation";
import type { ApiErrorResponse, FacebookPost, ScrapedContent, TokenStatus } from "@/types/facebook";

interface FacebookPageOption {
  id: string;
  name: string;
  accessToken: string;
  tasks: string[];
}

type LibraryMediaFilter = "all" | "with-image" | "text-only";
type LibrarySort = "newest" | "oldest" | "most-liked" | "most-commented" | "most-engaged";
type LibraryPreset = "none" | "last-7-days" | "last-30-days" | "high-engagement" | "with-images";
type TrendPoint = { date: string; score: number; x: number; y: number };

const TRUNCATION_AT = 280;
const RETRYABLE_STATUS_CODES = new Set([408, 425, 429, 500, 502, 503, 504]);
const SCRAPE_TIMEOUT_MS = 20_000;
const FETCH_POSTS_TIMEOUT_MS = 18_000;
const PUBLISH_TIMEOUT_MS = 25_000;
const MAX_VIDEO_FILE_BYTES = 512 * 1024 * 1024;
const KEYWORD_STOPWORDS = new Set([
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "for", "from", "had", "has", "have", "he", "her",
  "his", "i", "if", "in", "is", "it", "its", "me", "my", "not", "of", "on", "or", "our", "she", "so", "that",
  "the", "their", "them", "they", "this", "to", "us", "was", "we", "were", "what", "when", "where", "who", "will",
  "with", "you", "your", "và", "là", "cho", "các", "những", "đang", "được", "một", "với", "trong", "khi", "để"
]);

function engagementScore(post: FacebookPost) {
  return (post.likes?.summary.total_count ?? 0) + (post.comments?.summary.total_count ?? 0) * 2;
}

function getTopPerformers(sourcePosts: FacebookPost[], limit = 5) {
  return [...sourcePosts].sort((a, b) => engagementScore(b) - engagementScore(a)).slice(0, limit);
}

function extractKeywordInsights(sourcePosts: FacebookPost[], limit = 12) {
  const counter = new Map<string, number>();

  sourcePosts.forEach((post) => {
    const tokens = (post.message ?? "")
      .toLowerCase()
      .replace(/https?:\/\/\S+/g, " ")
      .replace(/[@#]/g, "")
      .replace(/[^a-z0-9\s\u00C0-\u024F\u1E00-\u1EFF]/g, " ")
      .split(/\s+/)
      .map((token) => token.trim())
      .filter((token) => token.length >= 3 && !KEYWORD_STOPWORDS.has(token));

    tokens.forEach((token) => {
      counter.set(token, (counter.get(token) ?? 0) + 1);
    });
  });

  return Array.from(counter.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([keyword, count]) => ({ keyword, count }));
}

function TruncationMarker({ text }: { text: string }) {
  if (!text) {
    return <span className="text-muted-foreground">Start typing to see smart truncation...</span>;
  }

  if (text.length <= TRUNCATION_AT) {
    return <span>{text}</span>;
  }

  return (
    <>
      <span>{text.slice(0, TRUNCATION_AT)}</span>
      <span className="rounded bg-warn/20 px-1 text-warn"> [See more starts here] </span>
      <span>{text.slice(TRUNCATION_AT)}</span>
    </>
  );
}

function isAbortError(error: unknown) {
  return error instanceof DOMException && error.name === "AbortError";
}

function waitWithSignal(ms: number, signal?: AbortSignal) {
  return new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      if (signal) {
        signal.removeEventListener("abort", onAbort);
      }
      resolve();
    }, ms);

    const onAbort = () => {
      clearTimeout(timer);
      reject(new DOMException("Aborted", "AbortError"));
    };

    if (signal) {
      if (signal.aborted) {
        onAbort();
        return;
      }
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

async function fetchWithRetry(
  requestFactory: () => Promise<Response>,
  options: { signal?: AbortSignal; maxRetries: number; baseDelayMs?: number }
) {
  const { signal, maxRetries, baseDelayMs = 450 } = options;
  let attempt = 0;

  while (true) {
    if (signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }

    try {
      const response = await requestFactory();
      const shouldRetryByStatus = !response.ok && RETRYABLE_STATUS_CODES.has(response.status) && attempt < maxRetries;
      if (!shouldRetryByStatus) {
        return response;
      }
    } catch (error) {
      if (isAbortError(error)) {
        throw error;
      }

      if (attempt >= maxRetries) {
        throw error;
      }
    }

    attempt += 1;
    const delay = baseDelayMs * 2 ** (attempt - 1);
    await waitWithSignal(delay, signal);
  }
}

function getApiErrorMessage(payload: unknown, fallback: string) {
  if (!payload || typeof payload !== "object") {
    return fallback;
  }

  const record = payload as Partial<ApiErrorResponse> & Record<string, unknown>;
  const code = typeof record.code === "string" ? record.code : "";
  const telemetry = record.meta && typeof record.meta === "object" ? record.meta as Record<string, unknown> : null;
  const hint = record.hint;
  const message = record.message;
  const error = record.error;
  const details = record.details;

  const operation = telemetry && typeof telemetry.operation === "string" ? telemetry.operation : "";
  const durationMs = telemetry && typeof telemetry.durationMs === "number" ? telemetry.durationMs : null;

  const appendTelemetry = (text: string) => {
    if (!operation && durationMs === null) {
      return text;
    }

    const parts = [operation, durationMs !== null ? `${Math.round(durationMs)}ms` : ""].filter(Boolean).join(" ");
    return parts ? `${text} (${parts})` : text;
  };

  if (code.startsWith("VALIDATION_")) {
    if (typeof details === "string" && details.trim()) {
      return appendTelemetry(details);
    }
    return appendTelemetry(typeof error === "string" && error.trim() ? error : "Please check your input values.");
  }

  if (typeof hint === "string" && hint.trim()) {
    return appendTelemetry(hint);
  }

  if (typeof message === "string" && message.trim()) {
    return appendTelemetry(message);
  }

  if (typeof details === "string" && details.trim()) {
    return appendTelemetry(details);
  }

  if (typeof error === "string" && error.trim()) {
    return appendTelemetry(error);
  }

  return appendTelemetry(fallback);
}

export default function Page() {
  const [pageId, setPageId] = useState("");
  const [pageToken, setPageToken] = useState("");
  const [pageName, setPageName] = useState("Your Facebook Page");
  const [pageAvatarUrl, setPageAvatarUrl] = useState("");
  const [availablePages, setAvailablePages] = useState<FacebookPageOption[]>([]);
  const [pagesLoading, setPagesLoading] = useState(false);

  const [tokenStatus, setTokenStatus] = useState<TokenStatus>("unknown");
  const [tokenMessage, setTokenMessage] = useState("Add Page ID + Token, then check status.");
  const [tokenChecking, setTokenChecking] = useState(false);

  const [externalUrl, setExternalUrl] = useState("");
  const [scraped, setScraped] = useState<ScrapedContent | null>(null);
  const [scrapeLoading, setScrapeLoading] = useState(false);
  const [scrapeError, setScrapeError] = useState("");

  const [posts, setPosts] = useState<FacebookPost[]>([]);
  const [fetchingPosts, setFetchingPosts] = useState(false);
  const [libraryError, setLibraryError] = useState("");

  const [message, setMessage] = useState("");
  const [imageUrl, setImageUrl] = useState("");
  const [selectedScrapedImageUrls, setSelectedScrapedImageUrls] = useState<string[]>([]);
  const [imageFile, setImageFile] = useState<File | null>(null);
  const [imagePreviewUrl, setImagePreviewUrl] = useState("");
  const [videoUrl, setVideoUrl] = useState("");
  const [videoFile, setVideoFile] = useState<File | null>(null);
  const [videoPreviewUrl, setVideoPreviewUrl] = useState("");
  const [videoMediaError, setVideoMediaError] = useState("");
  const [publishLoading, setPublishLoading] = useState(false);
  const [publishError, setPublishError] = useState("");
  const [imageUrlError, setImageUrlError] = useState(false);
  const [scheduledAt, setScheduledAt] = useState("");
  const [scheduleEnabled, setScheduleEnabled] = useState(false);
  const [librarySearch, setLibrarySearch] = useState("");
  const [libraryMediaFilter, setLibraryMediaFilter] = useState<LibraryMediaFilter>("all");
  const [librarySort, setLibrarySort] = useState<LibrarySort>("newest");
  const [libraryFromDate, setLibraryFromDate] = useState("");
  const [libraryToDate, setLibraryToDate] = useState("");
  const [selectedTrendDate, setSelectedTrendDate] = useState("");
  const [hoveredTrendDate, setHoveredTrendDate] = useState("");
  const [activeLibraryPreset, setActiveLibraryPreset] = useState<LibraryPreset>("none");

  const scrapeAbortRef = useRef<AbortController | null>(null);
  const fetchPostsAbortRef = useRef<AbortController | null>(null);
  const publishAbortRef = useRef<AbortController | null>(null);
  const scrapeRequestIdRef = useRef(0);
  const fetchRequestIdRef = useRef(0);
  const publishRequestIdRef = useRef(0);

  const charPct = Math.min(100, (message.length / TRUNCATION_AT) * 100);

  const tokenReady = useMemo(() => pageId.trim() && pageToken.trim(), [pageId, pageToken]);
  const filteredPosts = useMemo(() => {
    let result = [...posts];

    if (librarySearch.trim()) {
      const terms = librarySearch
        .toLowerCase()
        .split(/\s+/)
        .map((term) => term.trim())
        .filter(Boolean);

      result = result.filter((p) => {
        const haystack = `${p.message ?? ""} ${p.id ?? ""} ${p.created_time ?? ""}`.toLowerCase();
        return terms.every((term) => haystack.includes(term));
      });
    }

    if (libraryFromDate || libraryToDate) {
      const fromTs = libraryFromDate ? new Date(`${libraryFromDate}T00:00:00`).getTime() : Number.NEGATIVE_INFINITY;
      const toTs = libraryToDate ? new Date(`${libraryToDate}T23:59:59`).getTime() : Number.POSITIVE_INFINITY;

      result = result.filter((p) => {
        if (!p.created_time) return false;
        const ts = new Date(p.created_time).getTime();
        return ts >= fromTs && ts <= toTs;
      });
    }

    if (selectedTrendDate) {
      result = result.filter((p) => {
        if (!p.created_time) return false;
        return new Date(p.created_time).toISOString().slice(0, 10) === selectedTrendDate;
      });
    }

    if (libraryMediaFilter === "with-image") {
      result = result.filter((p) => Boolean(p.full_picture));
    } else if (libraryMediaFilter === "text-only") {
      result = result.filter((p) => !p.full_picture);
    }

    result.sort((a, b) => {
      switch (librarySort) {
        case "oldest":
          return new Date(a.created_time ?? 0).getTime() - new Date(b.created_time ?? 0).getTime();
        case "most-liked":
          return (b.likes?.summary.total_count ?? 0) - (a.likes?.summary.total_count ?? 0);
        case "most-commented":
          return (b.comments?.summary.total_count ?? 0) - (a.comments?.summary.total_count ?? 0);
        case "most-engaged":
          return engagementScore(b) - engagementScore(a);
        case "newest":
        default:
          return new Date(b.created_time ?? 0).getTime() - new Date(a.created_time ?? 0).getTime();
      }
    });

    return result;
  }, [posts, librarySearch, libraryMediaFilter, librarySort, libraryFromDate, libraryToDate, selectedTrendDate]);

  const totalPosts = posts.length;
  const filteredCount = filteredPosts.length;
  const dateRangeInvalid =
    Boolean(libraryFromDate) &&
    Boolean(libraryToDate) &&
    new Date(`${libraryFromDate}T00:00:00`).getTime() > new Date(`${libraryToDate}T23:59:59`).getTime();
  const postsWithImages = useMemo(() => posts.filter((post) => Boolean(post.full_picture)).length, [posts]);
  const averageEngagement = useMemo(() => {
    if (posts.length === 0) return 0;
    const total = posts.reduce(
      (sum, post) => sum + (post.likes?.summary.total_count ?? 0) + (post.comments?.summary.total_count ?? 0),
      0
    );
    return total / posts.length;
  }, [posts]);
  const topPerformer = useMemo(() => {
    if (posts.length === 0) return null;
    return getTopPerformers(posts, 1)[0];
  }, [posts]);
  const topPerformers = useMemo(
    () => getTopPerformers(filteredPosts, 5),
    [filteredPosts]
  );
  const keywordInsights = useMemo(() => extractKeywordInsights(filteredPosts, 12), [filteredPosts]);
  const activeSearchTerms = useMemo(() => {
    const seen = new Set<string>();
    const terms = librarySearch
      .split(/\s+/)
      .map((term) => term.trim())
      .filter(Boolean);

    return terms.filter((term) => {
      const normalized = term.toLowerCase();
      if (seen.has(normalized)) {
        return false;
      }
      seen.add(normalized);
      return true;
    });
  }, [librarySearch]);
  const engagementTrend = useMemo(() => {
    const byDay = new Map<string, number>();

    filteredPosts.forEach((post) => {
      if (!post.created_time) {
        return;
      }

      const day = new Date(post.created_time).toISOString().slice(0, 10);
      byDay.set(day, (byDay.get(day) ?? 0) + engagementScore(post));
    });

    const rawPoints = Array.from(byDay.entries())
      .sort((a, b) => a[0].localeCompare(b[0]))
      .slice(-14)
      .map(([date, score]) => ({ date, score }));

    if (rawPoints.length === 0) {
      return { points: [] as TrendPoint[], polyline: "", maxScore: 0 };
    }

    const maxScore = Math.max(...rawPoints.map((point) => point.score), 1);
    const plottedPoints: TrendPoint[] = rawPoints.map((point, index) => {
      if (rawPoints.length === 1) {
        return { ...point, x: 140, y: 36 };
      }

      const x = (index / (rawPoints.length - 1)) * 280;
      const y = 72 - (point.score / maxScore) * 72;
      return { ...point, x, y };
    });

    const polyline = plottedPoints
      .map((point) => {
        return `${point.x.toFixed(2)},${point.y.toFixed(2)}`;
      })
      .join(" ");

    return {
      points: plottedPoints,
      polyline: rawPoints.length === 1 ? "0,36 280,36" : polyline,
      maxScore: rawPoints.length === 1 ? rawPoints[0].score : maxScore
    };
  }, [filteredPosts]);
  const engagementDistribution = useMemo(() => {
    let low = 0;
    let medium = 0;
    let high = 0;

    filteredPosts.forEach((post) => {
      const score = engagementScore(post);
      if (score < 10) {
        low += 1;
      } else if (score < 30) {
        medium += 1;
      } else {
        high += 1;
      }
    });

    const total = filteredPosts.length || 1;
    return [
      { label: "Low (<10)", count: low, pct: Math.round((low / total) * 100), className: "bg-muted-foreground/25" },
      { label: "Medium (10-29)", count: medium, pct: Math.round((medium / total) * 100), className: "bg-warn/30" },
      { label: "High (30+)", count: high, pct: Math.round((high / total) * 100), className: "bg-success/30" }
    ];
  }, [filteredPosts]);
  const bestWeekdayInsight = useMemo(() => {
    const weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
    const stats = new Map<number, { total: number; count: number }>();

    filteredPosts.forEach((post) => {
      if (!post.created_time) {
        return;
      }

      const dayIndex = new Date(post.created_time).getDay();
      const current = stats.get(dayIndex) ?? { total: 0, count: 0 };
      current.total += engagementScore(post);
      current.count += 1;
      stats.set(dayIndex, current);
    });

    if (stats.size === 0) {
      return null;
    }

    let bestDay: number | null = null;
    let bestAverage = Number.NEGATIVE_INFINITY;

    stats.forEach((value, day) => {
      const avg = value.total / value.count;
      if (avg > bestAverage) {
        bestAverage = avg;
        bestDay = day;
      }
    });

    if (bestDay === null) {
      return null;
    }

    const bucket = stats.get(bestDay);
    if (!bucket) {
      return null;
    }

    return {
      day: weekdays[bestDay],
      average: bestAverage,
      postCount: bucket.count
    };
  }, [filteredPosts]);
  const activePreviewImageUrl = imagePreviewUrl || imageUrl;
  const activePreviewVideoUrl = videoPreviewUrl || videoUrl;
  const publishDisabled =
    publishLoading || !message.trim() || !tokenReady || (scheduleEnabled && !scheduledAt) || Boolean(videoMediaError);
  const publishBlockedReason = !message.trim()
    ? "Write a post message to enable publishing."
    : !tokenReady
    ? "Add your page ID and token first."
    : videoMediaError
    ? videoMediaError
    : scheduleEnabled && !scheduledAt
    ? "Choose a schedule time to enable publishing."
    : tokenStatus !== "green"
    ? "Token health is not checked yet, but you can still publish and the server will validate it."
    : "";

  const { toasts, addToast, dismiss } = useToast();

  // ── Dark mode ──────────────────────────────────────────────────────────────
  const [darkMode, setDarkMode] = useState(false);
  useEffect(() => {
    const saved = localStorage.getItem("darkMode");
    if (saved === "true") setDarkMode(true);
  }, []);
  useEffect(() => {
    document.documentElement.classList.toggle("dark", darkMode);
    localStorage.setItem("darkMode", String(darkMode));
  }, [darkMode]);

  // ── Draft persistence ──────────────────────────────────────────────────────
  useEffect(() => {
    try {
      const saved = localStorage.getItem("fb_draft");
      if (saved) {
        const draft = JSON.parse(saved) as { message?: string; imageUrl?: string; videoUrl?: string };
        if (draft.message) setMessage(draft.message);
        if (draft.imageUrl) setImageUrl(draft.imageUrl);
        if (draft.videoUrl) setVideoUrl(draft.videoUrl);
        addToast("Draft restored from your last session.", "info");
      }
    } catch { /* ignore */ }
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const draftTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    if (draftTimer.current) clearTimeout(draftTimer.current);
    draftTimer.current = setTimeout(() => {
      localStorage.setItem("fb_draft", JSON.stringify({ message, imageUrl, videoUrl }));
    }, 800);
    return () => { if (draftTimer.current) clearTimeout(draftTimer.current); };
  }, [message, imageUrl, videoUrl]);

  function clearDraft() {
    setMessage("");
    setImageUrl("");
    setVideoUrl("");
    setVideoMediaError("");
    setImageFile(null);
    setVideoFile(null);
    setImagePreviewUrl("");
    setVideoPreviewUrl("");
    setSelectedScrapedImageUrls([]);
    localStorage.removeItem("fb_draft");
    addToast("Draft cleared.", "info");
  }

  useEffect(() => {
    return () => {
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }

      if (videoPreviewUrl) {
        URL.revokeObjectURL(videoPreviewUrl);
      }

      scrapeAbortRef.current?.abort();
      fetchPostsAbortRef.current?.abort();
      publishAbortRef.current?.abort();
    };
  }, [imagePreviewUrl, videoPreviewUrl]);

  async function checkTokenHealth() {
    setTokenChecking(true);
    setTokenMessage("Checking token health...");

    try {
      const response = await fetch("/api/facebook/token-health", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageId, pageAccessToken: pageToken })
      });
      const result = await response.json();

      if (result.status === "green") {
        setTokenStatus("green");
        setTokenMessage(result.message || "Connected");
        if (result.pageName) {
          setPageName(result.pageName);
        }
      } else {
        setTokenStatus("red");
        setTokenMessage(getApiErrorMessage(result, "Re-authenticate"));
      }
    } catch {
      setTokenStatus("red");
      setTokenMessage("Could not verify token health.");
    } finally {
      setTokenChecking(false);
    }
  }

  async function loadPages() {
    if (!pageToken.trim()) {
      addToast("Paste a Facebook token first.", "error");
      return;
    }

    setPagesLoading(true);

    try {
      const response = await fetch("/api/facebook/pages", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ pageAccessToken: pageToken })
      });
      const result = await response.json();

      if (!response.ok) {
        throw new Error(getApiErrorMessage(result, "Unable to load pages."));
      }

      const pages = (result.pages || []) as FacebookPageOption[];
      setAvailablePages(pages);

      if (pages[0]) {
        setPageId(pages[0].id);
        setPageName(pages[0].name);
        setPageToken(pages[0].accessToken);
      }

      addToast(`Loaded ${pages.length} page${pages.length === 1 ? "" : "s"}.`, "success");
    } catch (error) {
      addToast(error instanceof Error ? error.message : "Unable to load pages.", "error");
    } finally {
      setPagesLoading(false);
    }
  }

  function selectPage(pageIdValue: string) {
    const page = availablePages.find((entry) => entry.id === pageIdValue);
    if (!page) {
      return;
    }

    setPageId(page.id);
    setPageName(page.name);
    setPageToken(page.accessToken);
    setTokenStatus("unknown");
    setTokenMessage("Page selected. Check token health to confirm access.");
  }

  async function runScrape() {
    scrapeAbortRef.current?.abort();
    const controller = new AbortController();
    scrapeAbortRef.current = controller;
    const requestId = ++scrapeRequestIdRef.current;
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, SCRAPE_TIMEOUT_MS);

    setScrapeLoading(true);
    setScrapeError("");

    try {
      const response = await fetchWithRetry(
        () =>
          fetch("/api/scrape", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url: externalUrl }),
            signal: controller.signal
          }),
        { signal: controller.signal, maxRetries: 1 }
      );

      const result = await response.json();
      if (requestId !== scrapeRequestIdRef.current) {
        return;
      }

      if (!response.ok) {
        throw new Error(getApiErrorMessage(result, "Scrape failed."));
      }

      setScraped(result);
      setMessage(result.description || result.title || "");
      if (imagePreviewUrl) {
        URL.revokeObjectURL(imagePreviewUrl);
      }
      setImageFile(null);
      setImagePreviewUrl("");
      const initialImage = result.imageUrl || result.imageUrls?.[0] || "";
      setImageUrl(initialImage);
      setSelectedScrapedImageUrls(initialImage ? [initialImage] : []);
      if (videoPreviewUrl) {
        URL.revokeObjectURL(videoPreviewUrl);
      }
      setVideoFile(null);
      setVideoPreviewUrl("");
      setVideoUrl("");
      setVideoMediaError("");
    } catch (error) {
      if (isAbortError(error)) {
        if (didTimeout) {
          const msg = "Scrape timed out. Please retry or use a simpler URL.";
          setScrapeError(msg);
          addToast(msg, "error");
        }
        return;
      }

      const msg =
        error instanceof Error
          ? error.message
          : "We couldn't extract an image from this link. You can upload one manually below.";
      setScrapeError(msg);
      addToast(msg, "error");
    } finally {
      clearTimeout(timeoutId);
      if (scrapeAbortRef.current === controller) {
        scrapeAbortRef.current = null;
      }
      if (requestId === scrapeRequestIdRef.current) {
        setScrapeLoading(false);
      }
    }
  }

  async function fetchPagePosts() {
    fetchPostsAbortRef.current?.abort();
    const controller = new AbortController();
    fetchPostsAbortRef.current = controller;
    const requestId = ++fetchRequestIdRef.current;
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, FETCH_POSTS_TIMEOUT_MS);

    setFetchingPosts(true);
    setLibraryError("");

    try {
      const response = await fetchWithRetry(
        () =>
          fetch("/api/facebook/fetch", {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              pageId,
              pageAccessToken: pageToken
            }),
            signal: controller.signal
          }),
        { signal: controller.signal, maxRetries: 2 }
      );
      const result = await response.json();
      if (requestId !== fetchRequestIdRef.current) {
        return;
      }

      if (!response.ok) {
        throw new Error(getApiErrorMessage(result, "Failed to fetch posts."));
      }

      setPosts(result.posts || []);
    } catch (error) {
      if (isAbortError(error)) {
        if (didTimeout) {
          setLibraryError("Fetching posts timed out. Please retry in a moment.");
        }
        return;
      }

      setLibraryError(error instanceof Error ? error.message : "Unable to fetch posts.");
    } finally {
      clearTimeout(timeoutId);
      if (fetchPostsAbortRef.current === controller) {
        fetchPostsAbortRef.current = null;
      }
      if (requestId === fetchRequestIdRef.current) {
        setFetchingPosts(false);
      }
    }
  }

  async function publishNow() {
    publishAbortRef.current?.abort();
    const controller = new AbortController();
    publishAbortRef.current = controller;
    const requestId = ++publishRequestIdRef.current;
    let didTimeout = false;
    const timeoutId = setTimeout(() => {
      didTimeout = true;
      controller.abort();
    }, PUBLISH_TIMEOUT_MS);

    setPublishLoading(true);
    setPublishError("");

    try {
      const response = await fetchWithRetry(
        () =>
          imageFile || videoFile
            ? fetch("/api/facebook/publish", {
                method: "POST",
                body: (() => {
                  const formData = new FormData();
                  formData.append("pageId", pageId);
                  formData.append("pageAccessToken", pageToken);
                  formData.append("message", message);
                  formData.append("scheduledAt", scheduleEnabled && scheduledAt ? scheduledAt : "");
                  if (imageFile) {
                    formData.append("imageFile", imageFile, imageFile.name);
                  }
                  if (videoFile) {
                    formData.append("videoFile", videoFile, videoFile.name);
                  }
                  if (videoUrl) {
                    formData.append("videoUrl", videoUrl);
                  }
                  return formData;
                })(),
                signal: controller.signal
              })
            : fetch("/api/facebook/publish", {
                method: "POST",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({
                  pageId,
                  pageAccessToken: pageToken,
                  message,
                  imageUrl,
                  imageUrls: selectedScrapedImageUrls.length > 0 ? selectedScrapedImageUrls : undefined,
                  videoUrl,
                  scheduledAt: scheduleEnabled && scheduledAt ? scheduledAt : undefined
                }),
                signal: controller.signal
              }),
        { signal: controller.signal, maxRetries: 2 }
      );

      const result = await response.json();
      if (requestId !== publishRequestIdRef.current) {
        return;
      }

      if (!response.ok) {
        throw new Error(getApiErrorMessage(result, "Publish failed"));
      }

      if (scheduleEnabled && scheduledAt) {
        addToast(`Post scheduled for ${new Date(scheduledAt).toLocaleString()}.`, "success");
      } else {
        addToast("Post published successfully.", "success");
      }
    } catch (error) {
      if (isAbortError(error)) {
        if (didTimeout) {
          const msg = "Publish timed out. Please retry publishing.";
          setPublishError(msg);
          addToast(msg, "error");
        }
        return;
      }

      const msg = error instanceof Error ? error.message : "Failed to publish.";
      setPublishError(msg);
      addToast(msg, "error");
    } finally {
      clearTimeout(timeoutId);
      if (publishAbortRef.current === controller) {
        publishAbortRef.current = null;
      }
      if (requestId === publishRequestIdRef.current) {
        setPublishLoading(false);
      }
    }
  }

  function applyPostTemplate(post: FacebookPost) {
    setMessage(post.message || "");
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setImageFile(null);
    setImagePreviewUrl("");
    setImageUrl(post.full_picture || "");
    setSelectedScrapedImageUrls(post.full_picture ? [post.full_picture] : []);
    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
    }
    setVideoFile(null);
    setVideoPreviewUrl("");
    setVideoUrl("");
  }

  function onSelectImageFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }

    const objectUrl = URL.createObjectURL(file);
    setImageFile(file);
    setImagePreviewUrl(objectUrl);
    setImageUrl("");
    setSelectedScrapedImageUrls([]);
    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
    }
    setVideoFile(null);
    setVideoPreviewUrl("");
    setVideoUrl("");
    setVideoMediaError("");
    setImageUrlError(false);
  }

  function onSelectVideoFile(event: React.ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];

    if (!file) {
      return;
    }

    if (!file.type.startsWith("video/")) {
      const msg = "Invalid video file type. Please choose a video file.";
      setVideoMediaError(msg);
      addToast(msg, "error");
      event.target.value = "";
      return;
    }

    if (file.size > MAX_VIDEO_FILE_BYTES) {
      const msg = `Video is too large. Maximum size is ${Math.round(MAX_VIDEO_FILE_BYTES / (1024 * 1024))}MB.`;
      setVideoMediaError(msg);
      addToast(msg, "error");
      event.target.value = "";
      return;
    }

    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
    }

    const objectUrl = URL.createObjectURL(file);
    setVideoFile(file);
    setVideoPreviewUrl(objectUrl);
    setVideoUrl("");
    setVideoMediaError("");

    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }
    setImageFile(null);
    setImagePreviewUrl("");
    setImageUrl("");
    setSelectedScrapedImageUrls([]);
    setImageUrlError(false);
  }

  function clearSelectedImage() {
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }

    setImageFile(null);
    setImagePreviewUrl("");
    setImageUrl("");
    setSelectedScrapedImageUrls([]);
    setImageUrlError(false);
  }

  function clearSelectedVideo() {
    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
    }

    setVideoFile(null);
    setVideoPreviewUrl("");
    setVideoUrl("");
    setVideoMediaError("");
  }

  function toggleScrapedImageSelection(url: string) {
    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }

    setImageFile(null);
    setImagePreviewUrl("");
    setImageUrlError(false);
    if (videoPreviewUrl) {
      URL.revokeObjectURL(videoPreviewUrl);
    }
    setVideoFile(null);
    setVideoPreviewUrl("");
    setVideoUrl("");
    setVideoMediaError("");
    setSelectedScrapedImageUrls((previous) => {
      const exists = previous.includes(url);
      const next = exists ? previous.filter((item) => item !== url) : [...previous, url];
      setImageUrl(next[0] ?? "");
      return next;
    });
  }

  function moveSelectedScrapedImage(url: string, direction: "left" | "right") {
    setSelectedScrapedImageUrls((previous) => {
      const index = previous.findIndex((item) => item === url);
      if (index < 0) {
        return previous;
      }

      const targetIndex = direction === "left" ? index - 1 : index + 1;
      if (targetIndex < 0 || targetIndex >= previous.length) {
        return previous;
      }

      const next = [...previous];
      [next[index], next[targetIndex]] = [next[targetIndex], next[index]];
      setImageUrl(next[0] ?? "");
      return next;
    });
  }

  function selectAllScrapedImages() {
    const all = scraped?.imageUrls ?? [];
    if (all.length === 0) {
      return;
    }

    if (imagePreviewUrl) {
      URL.revokeObjectURL(imagePreviewUrl);
    }

    setImageFile(null);
    setImagePreviewUrl("");
    setImageUrlError(false);
    setSelectedScrapedImageUrls(all);
    setImageUrl(all[0] ?? "");
  }

  function clearScrapedImageSelection() {
    setSelectedScrapedImageUrls([]);
    setImageUrl("");
    setImageUrlError(false);
  }

  const copyPostText = useCallback(
    (text: string) => {
      navigator.clipboard.writeText(text).then(() => addToast("Copied to clipboard.", "info"));
    },
    [addToast]
  );

  function applyLibraryPreset(preset: LibraryPreset) {
    setActiveLibraryPreset(preset);

    if (preset === "none") {
      return;
    }

    if (preset === "last-7-days") {
      const now = new Date();
      const from = new Date(now);
      from.setDate(now.getDate() - 7);
      setLibraryFromDate(from.toISOString().slice(0, 10));
      setLibraryToDate(now.toISOString().slice(0, 10));
      return;
    }

    if (preset === "last-30-days") {
      const now = new Date();
      const from = new Date(now);
      from.setDate(now.getDate() - 30);
      setLibraryFromDate(from.toISOString().slice(0, 10));
      setLibraryToDate(now.toISOString().slice(0, 10));
      return;
    }

    if (preset === "high-engagement") {
      setLibrarySort("most-engaged");
      return;
    }

    if (preset === "with-images") {
      setLibraryMediaFilter("with-image");
    }
  }

  function clearLibraryFilters() {
    setLibrarySearch("");
    setLibraryFromDate("");
    setLibraryToDate("");
    setSelectedTrendDate("");
    setLibraryMediaFilter("all");
    setLibrarySort("newest");
    setActiveLibraryPreset("none");
  }

  function toggleTrendDate(date: string) {
    setSelectedTrendDate((previous) => (previous === date ? "" : date));
    setActiveLibraryPreset("none");
  }

  function applyKeywordFilter(keyword: string) {
    setLibrarySearch((previous) => {
      const terms = previous
        .toLowerCase()
        .split(/\s+/)
        .map((term) => term.trim())
        .filter(Boolean);

      if (terms.includes(keyword.toLowerCase())) {
        return previous;
      }

      return previous.trim() ? `${previous.trim()} ${keyword}` : keyword;
    });
    setActiveLibraryPreset("none");
  }

  function removeSearchTerm(termToRemove: string) {
    setLibrarySearch((previous) =>
      previous
        .split(/\s+/)
        .map((term) => term.trim())
        .filter((term) => term && term.toLowerCase() !== termToRemove.toLowerCase())
        .join(" ")
    );
    setActiveLibraryPreset("none");
  }

  function buildExportAnalytics(sourcePosts: FacebookPost[]) {
    const topKeywords = extractKeywordInsights(sourcePosts, 8);
    const topPosts = getTopPerformers(sourcePosts, 5).map((post) => ({
      post_id: post.id,
      created_time: post.created_time ?? "",
      message_preview: (post.message ?? "").slice(0, 120),
      like_count: post.likes?.summary.total_count ?? 0,
      comment_count: post.comments?.summary.total_count ?? 0,
      engagement_score: engagementScore(post)
    }));

    return {
      total_posts: sourcePosts.length,
      top_keywords: topKeywords,
      top_performers: topPosts
    };
  }

  function mapPostsForExport(sourcePosts: FacebookPost[]) {
    return sourcePosts.map((post) => {
      const likeCount = post.likes?.summary.total_count ?? 0;
      const commentCount = post.comments?.summary.total_count ?? 0;
      return {
        post_id: post.id,
        page_id: pageId,
        page_name: pageName,
        created_time: post.created_time ?? "",
        message: post.message ?? "",
        message_length: (post.message ?? "").length,
        full_picture: post.full_picture ?? "",
        has_image: Boolean(post.full_picture),
        like_count: likeCount,
        comment_count: commentCount,
        share_count: 0,
        engagement_score: likeCount + commentCount * 2
      };
    });
  }

  function downloadTextFile(content: string, filename: string, mimeType: string) {
    const blob = new Blob([content], { type: mimeType });
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = filename;
    document.body.appendChild(anchor);
    anchor.click();
    document.body.removeChild(anchor);
    URL.revokeObjectURL(url);
  }

  function exportPostsJson(mode: "filtered" | "all") {
    const date = new Date().toISOString().slice(0, 10);
    const sourcePosts = mode === "filtered" ? filteredPosts : posts;
    const rows = mapPostsForExport(sourcePosts);
    const payload = {
      exported_at: new Date().toISOString(),
      mode,
      filters:
        mode === "filtered"
          ? {
              query: librarySearch,
              from_date: libraryFromDate,
              to_date: libraryToDate,
              media_filter: libraryMediaFilter,
              sort: librarySort
            }
          : null,
      analytics: buildExportAnalytics(sourcePosts),
      row_count: rows.length,
      rows
    };

    downloadTextFile(JSON.stringify(payload, null, 2), `fb-posts-${mode}-${date}.json`, "application/json;charset=utf-8");
    addToast(`Exported ${rows.length} posts as ${mode.toUpperCase()} JSON.`, "success");
  }

  function exportPostsCsv(mode: "filtered" | "all") {
    const date = new Date().toISOString().slice(0, 10);
    const sourcePosts = mode === "filtered" ? filteredPosts : posts;
    const rows = mapPostsForExport(sourcePosts);
    const analytics = buildExportAnalytics(sourcePosts);
    const header = [
      "post_id",
      "page_id",
      "page_name",
      "created_time",
      "message",
      "message_length",
      "has_image",
      "full_picture",
      "like_count",
      "comment_count",
      "share_count",
      "engagement_score"
    ];
    const escapeCsv = (value: string | number | boolean) => {
      const text = String(value);
      if (!/[",\n]/.test(text)) return text;
      return `"${text.replace(/"/g, '""')}"`;
    };

    const lines = rows.map((row) =>
      [
        row.post_id,
        row.page_id,
        row.page_name,
        row.created_time,
        row.message,
        row.message_length,
        row.has_image,
        row.full_picture,
        row.like_count,
        row.comment_count,
        row.share_count,
        row.engagement_score
      ].map(escapeCsv).join(",")
    );

    const metadataLines = [
      `# exported_at,${new Date().toISOString()}`,
      `# mode,${mode}`,
      `# row_count,${rows.length}`,
      `# top_keywords,${analytics.top_keywords.map((item) => `${item.keyword}:${item.count}`).join(" | ") || "none"}`,
      `# top_performers,${analytics.top_performers.map((item) => `${item.post_id}:${item.engagement_score}`).join(" | ") || "none"}`
    ];
    const csv = `\uFEFF${[...metadataLines, "", header.join(","), ...lines].join("\r\n")}`;
    downloadTextFile(csv, `fb-posts-${mode}-${date}.csv`, "text/csv;charset=utf-8");
    addToast(`Exported ${rows.length} posts as ${mode.toUpperCase()} CSV.`, "success");
  }

  return (
    <main className="min-h-screen pb-10 pt-8">
      <section className="container relative">
        <div className="card-grid absolute inset-0 -z-10 rounded-3xl" />

        <header className="mb-6 flex flex-col gap-4 md:flex-row md:items-end md:justify-between">
          <div>
            <p className="mb-2 inline-flex items-center gap-2 rounded-full bg-secondary px-3 py-1 text-xs font-semibold uppercase tracking-wider text-secondary-foreground">
              <Sparkles className="h-3.5 w-3.5" />
              Content Studio
            </p>
            <h1 className="font-[var(--font-heading)] text-3xl font-bold md:text-5xl">
              Facebook Automation Dashboard
            </h1>
            <p className="mt-2 max-w-2xl text-sm text-muted-foreground md:text-base">
              Scrape from any URL, pull your existing posts, refine copy with smart truncation, and publish confidently with a pixel-close Facebook preview.
            </p>
          </div>
          <div className="flex items-center gap-3">
            <button
              onClick={() => setDarkMode((d) => !d)}
              className="flex h-9 w-9 items-center justify-center rounded-full border border-border bg-card text-muted-foreground shadow-sm transition hover:text-foreground"
              aria-label="Toggle dark mode"
            >
              {darkMode ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
            </button>
            <Badge variant={tokenStatus === "green" ? "success" : tokenStatus === "red" ? "danger" : "outline"}>
              {tokenStatus === "green" ? "Ready to publish" : tokenStatus === "red" ? "Action required" : "Setup needed"}
            </Badge>
          </div>
        </header>

        <div className="grid gap-6 lg:grid-cols-[1.12fr,0.88fr]">
          <div className="space-y-6">
            <Card>
              <CardHeader>
                <CardTitle>Facebook Authentication</CardTitle>
                <CardDescription>
                  Store your Page ID and either a user token or page token for this session. The server will resolve the matching Page token automatically when possible.
                </CardDescription>
              </CardHeader>
              <CardContent className="space-y-3">
                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Facebook Page ID</label>
                    <Input
                      placeholder="123456789012345"
                      value={pageId}
                      onChange={(e) => setPageId(e.target.value)}
                    />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Facebook User or Page Access Token</label>
                    <Input
                      type="password"
                      placeholder="EAAB..."
                      value={pageToken}
                      onChange={(e) => setPageToken(e.target.value)}
                    />
                  </div>
                </div>

                <div className="space-y-1.5">
                  <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                    <Button variant="secondary" disabled={!pageToken || pagesLoading} onClick={loadPages}>
                      {pagesLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading Pages
                        </>
                      ) : (
                        "Load My Pages"
                      )}
                    </Button>
                    <p className="text-xs text-muted-foreground">
                      Use your token to list accessible pages and auto-fill the correct page ID.
                    </p>
                  </div>

                  {availablePages.length > 0 ? (
                    <select
                      value={pageId}
                      onChange={(e) => selectPage(e.target.value)}
                      className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                    >
                      {availablePages.map((page) => (
                        <option key={page.id} value={page.id}>
                          {page.name} ({page.id})
                        </option>
                      ))}
                    </select>
                  ) : null}
                </div>

                <div className="grid gap-3 md:grid-cols-2">
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Preview Page Name</label>
                    <Input value={pageName} onChange={(e) => setPageName(e.target.value)} />
                  </div>
                  <div className="space-y-1.5">
                    <label className="text-sm font-medium">Preview Avatar URL</label>
                    <Input
                      placeholder="https://..."
                      value={pageAvatarUrl}
                      onChange={(e) => setPageAvatarUrl(e.target.value)}
                    />
                  </div>
                </div>

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center">
                  <Button disabled={!tokenReady || tokenChecking} onClick={checkTokenHealth}>
                    {tokenChecking ? (
                      <>
                        <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                        Checking
                      </>
                    ) : (
                      <>
                        <RefreshCcw className="mr-2 h-4 w-4" />
                        Check Token Health
                      </>
                    )}
                  </Button>
                  <TokenHealthIndicator status={tokenStatus} text={tokenMessage} />
                </div>
              </CardContent>
            </Card>

            <Tabs defaultValue="composer" className="w-full">
              <TabsList>
                <TabsTrigger value="composer">Composer</TabsTrigger>
                <TabsTrigger value="library">Content Library</TabsTrigger>
              </TabsList>

              <TabsContent value="composer" className="space-y-6">
                <Card>
                  <CardHeader>
                    <CardTitle>External Scraper Module</CardTitle>
                    <CardDescription>
                      Extract title, summary, and image from an external URL with Playwright.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="flex flex-col gap-3 md:flex-row">
                      <Input
                        placeholder="https://example.com/article"
                        value={externalUrl}
                        onChange={(e) => setExternalUrl(e.target.value)}
                        aria-label="External URL to scrape"
                      />
                      <Button onClick={runScrape} disabled={!externalUrl || scrapeLoading}>
                        {scrapeLoading ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Scraping
                          </>
                        ) : (
                          <>
                            <Wand2 className="mr-2 h-4 w-4" /> Scrape URL
                          </>
                        )}
                      </Button>
                    </div>

                    {scrapeLoading ? <ScrapeSkeleton /> : null}

                    {!scrapeLoading && scraped ? (
                      <div className="rounded-xl border border-border bg-card p-4">
                        <p className="text-sm font-semibold">{scraped.title || "Untitled page"}</p>
                        <p className="mt-1 text-sm text-muted-foreground">{scraped.description}</p>
                        {(scraped.imageUrls?.length ?? 0) > 0 ? (
                          <>
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                              <p className="text-xs text-muted-foreground">
                                Found {scraped.imageUrls?.length ?? 0} image candidates. Click to select multiple images for one post.
                              </p>
                              <div className="flex items-center gap-2">
                                <button
                                  type="button"
                                  onClick={selectAllScrapedImages}
                                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition hover:border-primary/60 hover:bg-primary/5"
                                >
                                  Select all
                                </button>
                                <button
                                  type="button"
                                  onClick={clearScrapedImageSelection}
                                  className="rounded-md border border-border bg-background px-2 py-1 text-[11px] font-medium text-foreground transition hover:border-primary/60 hover:bg-primary/5"
                                >
                                  Clear selection
                                </button>
                              </div>
                            </div>
                            <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                              {(scraped.imageUrls ?? []).map((url) => (
                                <button
                                  key={url}
                                  type="button"
                                  onClick={() => toggleScrapedImageSelection(url)}
                                  className={`relative overflow-hidden rounded-md border transition ${selectedScrapedImageUrls.includes(url) ? "border-primary ring-2 ring-primary shadow-[0_0_0_1px_hsl(var(--primary))]" : "border-border hover:border-primary/60"}`}
                                  title={url}
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={url}
                                    alt="Scraped candidate"
                                    className="h-20 w-full object-cover"
                                  />
                                  {selectedScrapedImageUrls.includes(url) ? (
                                    <span className="absolute right-1.5 top-1.5 inline-flex h-5 min-w-5 items-center justify-center rounded-full bg-primary px-1 text-[10px] font-bold text-primary-foreground">
                                      ✓
                                    </span>
                                  ) : null}
                                </button>
                              ))}
                            </div>
                            <p className="mt-2 break-all text-[11px] text-muted-foreground">
                              Selected {selectedScrapedImageUrls.length} image{selectedScrapedImageUrls.length === 1 ? "" : "s"}. First selected image is used in preview.
                            </p>
                            {selectedScrapedImageUrls.length > 1 ? (
                              <div className="mt-2 space-y-1 rounded-md border border-border bg-muted/20 p-2">
                                <p className="text-[11px] font-medium text-muted-foreground">Selected order (used for multi-image post):</p>
                                {selectedScrapedImageUrls.map((url, index) => (
                                  <div key={url} className="flex items-center justify-between gap-2 rounded bg-background px-2 py-1 text-[11px]">
                                    <span className="truncate">{index + 1}. {url}</span>
                                    <div className="flex items-center gap-1">
                                      <button
                                        type="button"
                                        onClick={() => moveSelectedScrapedImage(url, "left")}
                                        disabled={index === 0}
                                        className="rounded border border-border px-1.5 py-0.5 disabled:opacity-40"
                                      >
                                        ←
                                      </button>
                                      <button
                                        type="button"
                                        onClick={() => moveSelectedScrapedImage(url, "right")}
                                        disabled={index === selectedScrapedImageUrls.length - 1}
                                        className="rounded border border-border px-1.5 py-0.5 disabled:opacity-40"
                                      >
                                        →
                                      </button>
                                    </div>
                                  </div>
                                ))}
                              </div>
                            ) : null}
                          </>
                        ) : scraped.imageUrl ? (
                          <p className="mt-2 break-all text-xs text-muted-foreground">Image: {scraped.imageUrl}</p>
                        ) : (
                          <p className="mt-2 text-xs text-warn">No image extracted, add one manually below.</p>
                        )}
                      </div>
                    ) : null}

                    {scrapeError ? (
                      <div className="rounded-md border border-warn/50 bg-warn/10 p-3 text-sm text-warn">
                        <p className="font-medium">Action needed</p>
                        <p>{scrapeError}</p>
                        <button
                          type="button"
                          onClick={runScrape}
                          disabled={!externalUrl || scrapeLoading}
                          className="mt-2 rounded-md bg-warn/20 px-2.5 py-1 text-xs font-medium hover:bg-warn/30 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Retry scrape
                        </button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>

                <Card>
                  <CardHeader>
                    <CardTitle>Content Editor</CardTitle>
                    <CardDescription>
                      Fine-tune your copy and media. Long posts are supported, and the marker below only shows where Facebook may collapse text in some placements.
                    </CardDescription>
                  </CardHeader>
                  <CardContent className="space-y-4">
                    <div className="space-y-1.5">
                      <div className="flex items-center justify-between">
                        <label className="text-sm font-medium">Post Message</label>
                        <Button variant="ghost" size="sm" onClick={clearDraft} className="h-7 text-xs text-muted-foreground">
                          Clear draft
                        </Button>
                      </div>
                      <Textarea
                        value={message}
                        onChange={(e) => setMessage(e.target.value)}
                        className="min-h-[160px]"
                        placeholder="Write your Facebook post..."
                      />
                      <div className="space-y-1.5">
                        <div className="h-1.5 w-full overflow-hidden rounded-full bg-muted">
                          <div
                            className="h-full rounded-full transition-all duration-300"
                            style={{
                              width: `${charPct}%`,
                              backgroundColor:
                                charPct >= 100
                                    ? "hsl(var(--warn))"
                                  : charPct >= 80
                                  ? "hsl(var(--warn))"
                                  : "hsl(var(--success))"
                            }}
                          />
                        </div>
                        <span className="text-xs text-muted-foreground">
                          {message.length} characters total. Around {TRUNCATION_AT} characters is where Facebook often starts a &quot;See more&quot; fold in preview-heavy placements.
                        </span>
                      </div>
                      <div className="rounded-md border border-border bg-muted/40 p-2 text-xs leading-relaxed">
                        <TruncationMarker text={message} />
                      </div>
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Image URL</label>
                      <Input
                        value={imageUrl}
                        onChange={(e) => {
                          if (imagePreviewUrl) {
                            URL.revokeObjectURL(imagePreviewUrl);
                          }
                          setImageFile(null);
                          setImagePreviewUrl("");
                          setSelectedScrapedImageUrls([]);
                          if (videoPreviewUrl) {
                            URL.revokeObjectURL(videoPreviewUrl);
                          }
                          setVideoFile(null);
                          setVideoPreviewUrl("");
                          setVideoUrl("");
                          setImageUrl(e.target.value);
                          setImageUrlError(false);
                        }}
                        placeholder="https://..."
                      />
                      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-medium">Or upload directly</p>
                            <p className="text-xs text-muted-foreground">
                              Choose an image from your device to post it directly to Facebook. Uploaded images override the URL field.
                            </p>
                          </div>
                          <input
                            type="file"
                            accept="image/*"
                            onChange={onSelectImageFile}
                            className="block text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary-foreground hover:file:bg-primary/90"
                          />
                        </div>
                        {imageFile ? (
                          <div className="mt-2 flex items-center justify-between gap-3 rounded-md bg-background px-3 py-2 text-xs text-muted-foreground">
                            <span className="truncate">Selected file: {imageFile.name}</span>
                            <button
                              type="button"
                              onClick={clearSelectedImage}
                              className="rounded px-2 py-1 font-medium text-primary hover:bg-primary/10 transition"
                            >
                              Remove
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {activePreviewImageUrl ? (
                        <div className="overflow-hidden rounded-lg border border-border">
                          {imageUrlError ? (
                            <div className="flex items-center gap-2 p-2 text-xs text-warn">
                              <AlertCircle className="h-3.5 w-3.5 shrink-0" /> Invalid image URL — enter a direct image link.
                            </div>
                          ) : (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={activePreviewImageUrl}
                              alt="Preview"
                              className="max-h-36 w-full object-cover"
                              onError={() => {
                                if (imageFile) {
                                  addToast("The selected image could not be previewed.", "error");
                                  return;
                                }

                                setImageUrlError(true);
                              }}
                            />
                          )}
                        </div>
                      ) : null}
                    </div>

                    <div className="space-y-1.5">
                      <label className="text-sm font-medium">Video URL</label>
                      <Input
                        value={videoUrl}
                        onChange={(e) => {
                          if (videoPreviewUrl) {
                            URL.revokeObjectURL(videoPreviewUrl);
                          }

                          setVideoFile(null);
                          setVideoPreviewUrl("");
                          setVideoUrl(e.target.value);
                          const urlValidation = validateOptionalVideoUrl(e.target.value.trim());
                          setVideoMediaError(urlValidation.ok ? "" : urlValidation.reason);

                          if (imagePreviewUrl) {
                            URL.revokeObjectURL(imagePreviewUrl);
                          }
                          setImageFile(null);
                          setImagePreviewUrl("");
                          setImageUrl("");
                          setSelectedScrapedImageUrls([]);
                          setImageUrlError(false);
                        }}
                        placeholder="https://...mp4"
                      />
                      <div className="rounded-lg border border-dashed border-border bg-muted/20 p-3">
                        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                          <div>
                            <p className="text-sm font-medium">Or upload video directly</p>
                            <p className="text-xs text-muted-foreground">
                              Choose a video file to post directly to Facebook. Video media overrides image selections. Max {Math.round(MAX_VIDEO_FILE_BYTES / (1024 * 1024))}MB.
                            </p>
                          </div>
                          <input
                            type="file"
                            accept="video/*"
                            onChange={onSelectVideoFile}
                            className="block text-xs text-muted-foreground file:mr-3 file:rounded-md file:border-0 file:bg-primary file:px-3 file:py-2 file:text-sm file:font-medium file:text-primary-foreground hover:file:bg-primary/90"
                          />
                        </div>
                        {videoFile ? (
                          <div className="mt-2 flex items-center justify-between gap-3 rounded-md bg-background px-3 py-2 text-xs text-muted-foreground">
                            <span className="truncate">Selected video: {videoFile.name}</span>
                            <button
                              type="button"
                              onClick={clearSelectedVideo}
                              className="rounded px-2 py-1 font-medium text-primary hover:bg-primary/10 transition"
                            >
                              Remove
                            </button>
                          </div>
                        ) : null}
                      </div>
                      {videoMediaError ? <p className="text-xs text-danger">{videoMediaError}</p> : null}
                      {activePreviewVideoUrl ? (
                        <div className="overflow-hidden rounded-lg border border-border bg-black/80">
                          <video
                            src={activePreviewVideoUrl}
                            controls
                            className="max-h-52 w-full"
                          />
                        </div>
                      ) : null}
                    </div>

                    <div className="space-y-2">
                      <label className="flex cursor-pointer items-center gap-2 text-sm font-medium select-none">
                        <input
                          type="checkbox"
                          className="h-4 w-4 accent-primary"
                          checked={scheduleEnabled}
                          onChange={(e) => setScheduleEnabled(e.target.checked)}
                        />
                        Schedule for later
                      </label>
                      {scheduleEnabled ? (
                        <Input
                          type="datetime-local"
                          value={scheduledAt}
                          onChange={(e) => setScheduledAt(e.target.value)}
                          min={new Date(Date.now() + 60_000).toISOString().slice(0, 16)}
                          className="w-fit"
                        />
                      ) : null}
                    </div>

                    <Button
                      onClick={publishNow}
                      disabled={publishDisabled}
                      className="w-full sm:w-auto"
                    >
                      {publishLoading ? (
                        <>
                          <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Posting
                        </>
                      ) : (
                        scheduleEnabled ? "Schedule Post" : "Post Now"
                      )}
                    </Button>
                    {publishBlockedReason ? (
                      <p className="text-xs text-muted-foreground">{publishBlockedReason}</p>
                    ) : null}
                    {publishError ? (
                      <div className="rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
                        <p className="font-medium">Publish failed</p>
                        <p className="mt-1">{publishError}</p>
                        <button
                          type="button"
                          onClick={publishNow}
                          disabled={publishLoading}
                          className="mt-2 rounded-md bg-danger/15 px-2.5 py-1 text-xs font-medium hover:bg-danger/25 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Retry publish
                        </button>
                      </div>
                    ) : null}
                  </CardContent>
                </Card>
              </TabsContent>

              <TabsContent value="library">
                <Card>
                  <CardHeader>
                    <CardTitle>Recent Posts</CardTitle>
                    <CardDescription>
                      Pull your latest page posts and click one to use it as a template.
                    </CardDescription>
                  </CardHeader>
                  <CardContent>
                    <div className="mb-4 flex flex-wrap items-center gap-2">
                      <Button onClick={fetchPagePosts} disabled={!tokenReady || fetchingPosts}>
                        {fetchingPosts ? (
                          <>
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" /> Loading
                          </>
                        ) : (
                          "Fetch Posts"
                        )}
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => exportPostsJson("filtered")}
                        disabled={filteredPosts.length === 0}
                      >
                        Export Filtered JSON
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => exportPostsCsv("filtered")}
                        disabled={filteredPosts.length === 0}
                      >
                        Export Filtered CSV
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => exportPostsJson("all")}
                        disabled={posts.length === 0}
                      >
                        Export All JSON
                      </Button>
                      <Button
                        variant="secondary"
                        onClick={() => exportPostsCsv("all")}
                        disabled={posts.length === 0}
                      >
                        Export All CSV
                      </Button>
                    </div>

                    {libraryError ? (
                      <div className="mb-4 rounded-md border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
                        <p>{libraryError}</p>
                        <button
                          type="button"
                          onClick={fetchPagePosts}
                          disabled={fetchingPosts || !tokenReady}
                          className="mt-2 rounded-md bg-danger/15 px-2.5 py-1 text-xs font-medium hover:bg-danger/25 disabled:cursor-not-allowed disabled:opacity-60"
                        >
                          Retry fetch
                        </button>
                      </div>
                    ) : null}

                    {posts.length > 0 ? (
                      <div className="mb-4 space-y-3">
                        <div className="flex flex-wrap gap-2">
                          <Button variant={activeLibraryPreset === "last-7-days" ? "default" : "secondary"} size="sm" onClick={() => applyLibraryPreset("last-7-days")}>Last 7 days</Button>
                          <Button variant={activeLibraryPreset === "last-30-days" ? "default" : "secondary"} size="sm" onClick={() => applyLibraryPreset("last-30-days")}>Last 30 days</Button>
                          <Button variant={activeLibraryPreset === "high-engagement" ? "default" : "secondary"} size="sm" onClick={() => applyLibraryPreset("high-engagement")}>High engagement</Button>
                          <Button variant={activeLibraryPreset === "with-images" ? "default" : "secondary"} size="sm" onClick={() => applyLibraryPreset("with-images")}>With images</Button>
                          <Button variant="ghost" size="sm" onClick={clearLibraryFilters}>Clear filters</Button>
                        </div>

                        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-4">
                          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Total Posts</p>
                            <p className="text-lg font-semibold">{totalPosts}</p>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Filtered</p>
                            <p className="text-lg font-semibold">{filteredCount}</p>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">With Images</p>
                            <p className="text-lg font-semibold">{postsWithImages}</p>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Avg. Engagement</p>
                            <p className="text-lg font-semibold">{averageEngagement.toFixed(1)}</p>
                          </div>
                          <div className="rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-[11px] uppercase tracking-wide text-muted-foreground">Top Performer</p>
                            <p className="truncate text-sm font-semibold">
                              {topPerformer?.created_time
                                ? new Date(topPerformer.created_time).toLocaleDateString()
                                : "No top performer yet."}
                            </p>
                          </div>
                        </div>

                        <div className="grid gap-2 md:grid-cols-5">
                          <Input
                            placeholder="Search by keywords, date, or ID..."
                            value={librarySearch}
                            aria-label="Search posts in content library"
                            onChange={(e) => {
                              setLibrarySearch(e.target.value);
                              setActiveLibraryPreset("none");
                            }}
                          />
                          <Input
                            type="date"
                            value={libraryFromDate}
                            aria-label="From date filter"
                            onChange={(e) => {
                              setLibraryFromDate(e.target.value);
                              setActiveLibraryPreset("none");
                            }}
                          />
                          <Input
                            type="date"
                            value={libraryToDate}
                            aria-label="To date filter"
                            onChange={(e) => {
                              setLibraryToDate(e.target.value);
                              setActiveLibraryPreset("none");
                            }}
                          />
                          <select
                            value={libraryMediaFilter}
                            aria-label="Filter by media type"
                            onChange={(e) => {
                              setLibraryMediaFilter(e.target.value as LibraryMediaFilter);
                              setActiveLibraryPreset("none");
                            }}
                            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <option value="all">All</option>
                            <option value="with-image">With Image</option>
                            <option value="text-only">Text Only</option>
                          </select>
                          <select
                            value={librarySort}
                            aria-label="Sort posts"
                            onChange={(e) => {
                              setLibrarySort(e.target.value as LibrarySort);
                              setActiveLibraryPreset("none");
                            }}
                            className="flex h-10 w-full rounded-md border border-input bg-background px-3 py-2 text-sm text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <option value="newest">Newest First</option>
                            <option value="oldest">Oldest First</option>
                            <option value="most-liked">Most Liked</option>
                            <option value="most-commented">Most Commented</option>
                            <option value="most-engaged">Most Engaged</option>
                          </select>
                        </div>

                        {activeSearchTerms.length > 0 ? (
                          <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-muted/20 px-3 py-2">
                            <p className="text-xs text-muted-foreground">Active terms:</p>
                            {activeSearchTerms.map((term) => (
                              <button
                                key={term.toLowerCase()}
                                type="button"
                                onClick={() => removeSearchTerm(term)}
                                className="inline-flex items-center gap-1 rounded-full border border-border bg-background px-2 py-0.5 text-xs font-medium text-foreground transition hover:border-danger/60 hover:bg-danger/10"
                                title="Remove this term"
                              >
                                <span>{term}</span>
                                <span aria-hidden>×</span>
                              </button>
                            ))}
                            <button
                              type="button"
                              onClick={() => setLibrarySearch("")}
                              className="text-xs font-medium text-muted-foreground underline-offset-2 hover:text-foreground hover:underline"
                            >
                              Clear terms
                            </button>
                          </div>
                        ) : null}

                        {selectedTrendDate ? (
                          <div className="flex items-center gap-2 rounded-lg border border-primary/30 bg-primary/10 px-3 py-2 text-xs text-foreground">
                            <span>Trend day filter: {selectedTrendDate}</span>
                            <button
                              type="button"
                              onClick={() => setSelectedTrendDate("")}
                              className="rounded px-1.5 py-0.5 font-medium text-primary transition hover:bg-primary/10"
                            >
                              Clear
                            </button>
                          </div>
                        ) : null}

                        {dateRangeInvalid ? (
                          <p className="text-xs text-danger">Date range is invalid: &quot;From&quot; must be earlier than or equal to &quot;To&quot;.</p>
                        ) : null}

                        <div className="grid gap-3 lg:grid-cols-2">
                          <div className="rounded-xl border border-border bg-muted/20 p-3">
                            <p className="text-sm font-semibold">Top 5 Performers (Filtered)</p>
                            <div className="mt-2 space-y-2">
                              {topPerformers.length === 0 ? (
                                <p className="text-xs text-muted-foreground">No posts match the current filters.</p>
                              ) : (
                                topPerformers.map((post, index) => (
                                  <div key={post.id} className="flex items-start justify-between gap-3 rounded-md border border-border bg-background/80 p-2">
                                    <div className="min-w-0">
                                      <p className="truncate text-xs font-medium">
                                        {index + 1}. {post.message || "(No message body)"}
                                      </p>
                                      <p className="text-[11px] text-muted-foreground">
                                        {post.created_time ? new Date(post.created_time).toLocaleDateString() : "Unknown date"}
                                      </p>
                                    </div>
                                    <Badge variant="outline" className="shrink-0">
                                      Score {engagementScore(post)}
                                    </Badge>
                                  </div>
                                ))
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-border bg-muted/20 p-3">
                            <p className="text-sm font-semibold">Keyword Insights</p>
                            <p className="mt-1 text-xs text-muted-foreground">
                              Frequent words from currently filtered posts.
                            </p>
                            <div className="mt-3 flex flex-wrap gap-2">
                              {keywordInsights.length === 0 ? (
                                <p className="text-xs text-muted-foreground">Not enough content for keyword extraction.</p>
                              ) : (
                                keywordInsights.map((item) => (
                                  <button
                                    key={item.keyword}
                                    type="button"
                                    onClick={() => applyKeywordFilter(item.keyword)}
                                    className="inline-flex items-center rounded-full border border-border bg-background px-2.5 py-0.5 text-xs font-medium text-foreground transition hover:border-primary/60 hover:bg-primary/5"
                                    title="Add keyword to search filter"
                                  >
                                    {item.keyword} ({item.count})
                                  </button>
                                ))
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-border bg-muted/20 p-3 lg:col-span-2">
                            <div className="flex items-center justify-between gap-3">
                              <p className="text-sm font-semibold">Engagement Trend (Filtered)</p>
                              <p className="text-xs text-muted-foreground">
                                {engagementTrend.points.length > 0
                                  ? `${engagementTrend.points.length} day window • peak ${engagementTrend.maxScore}`
                                  : "No dated posts in current filters"}
                              </p>
                            </div>
                            <div className="mt-3 rounded-lg border border-border bg-background/70 p-2">
                              {engagementTrend.points.length === 0 ? (
                                <p className="text-xs text-muted-foreground">No data to render trend yet.</p>
                              ) : (
                                <>
                                  <svg viewBox="0 0 280 72" className="h-20 w-full" role="img" aria-label="Engagement trend chart">
                                    <line x1="0" y1="72" x2="280" y2="72" className="stroke-border" strokeWidth="1" />
                                    <polyline
                                      points={engagementTrend.polyline}
                                      fill="none"
                                      className="stroke-primary"
                                      strokeWidth="2.5"
                                      strokeLinecap="round"
                                      strokeLinejoin="round"
                                    />
                                    {engagementTrend.points.map((point) => (
                                      <circle
                                        key={point.date}
                                        cx={point.x}
                                        cy={point.y}
                                        r={selectedTrendDate === point.date ? 4.5 : 3.2}
                                        className={selectedTrendDate === point.date ? "fill-primary" : "fill-primary/70"}
                                        onClick={() => toggleTrendDate(point.date)}
                                        onMouseEnter={() => setHoveredTrendDate(point.date)}
                                        onMouseLeave={() => setHoveredTrendDate("")}
                                        onFocus={() => setHoveredTrendDate(point.date)}
                                        onBlur={() => setHoveredTrendDate("")}
                                        onKeyDown={(event) => {
                                          if (event.key === "Enter" || event.key === " ") {
                                            event.preventDefault();
                                            toggleTrendDate(point.date);
                                          }
                                        }}
                                        tabIndex={0}
                                        role="button"
                                        aria-label={`Filter trend data by ${point.date} with score ${point.score}`}
                                      >
                                        <title>{`${point.date}: ${point.score}`}</title>
                                      </circle>
                                    ))}
                                  </svg>
                                  <div className="mt-1 flex items-center justify-between text-[11px] text-muted-foreground">
                                    <span>{engagementTrend.points[0]?.date ?? ""}</span>
                                    <span>{engagementTrend.points[engagementTrend.points.length - 1]?.date ?? ""}</span>
                                  </div>
                                  <p className="mt-1 text-[11px] text-muted-foreground" aria-live="polite">
                                    {hoveredTrendDate
                                      ? `${hoveredTrendDate} • score ${engagementTrend.points.find((point) => point.date === hoveredTrendDate)?.score ?? 0}`
                                      : selectedTrendDate
                                      ? `Active day filter: ${selectedTrendDate}`
                                      : "Tip: hover or focus a point, then press Enter/Space to filter by that day."}
                                  </p>
                                </>
                              )}
                            </div>
                          </div>

                          <div className="rounded-xl border border-border bg-muted/20 p-3">
                            <p className="text-sm font-semibold">Engagement Distribution</p>
                            <div className="mt-2 space-y-2">
                              {engagementDistribution.map((item) => (
                                <div key={item.label}>
                                  <div className="mb-1 flex items-center justify-between text-[11px] text-muted-foreground">
                                    <span>{item.label}</span>
                                    <span>{item.count} posts ({item.pct}%)</span>
                                  </div>
                                  <div className="h-2 w-full overflow-hidden rounded-full bg-muted">
                                    <div
                                      className={`h-full rounded-full ${item.className}`}
                                      style={{ width: `${item.pct}%` }}
                                    />
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>

                          <div className="rounded-xl border border-border bg-muted/20 p-3">
                            <p className="text-sm font-semibold">Best Posting Day</p>
                            {bestWeekdayInsight ? (
                              <div className="mt-2 space-y-1 text-sm">
                                <p className="font-medium text-foreground">{bestWeekdayInsight.day}</p>
                                <p className="text-xs text-muted-foreground">
                                  Avg engagement {bestWeekdayInsight.average.toFixed(1)} across {bestWeekdayInsight.postCount} post{bestWeekdayInsight.postCount === 1 ? "" : "s"}.
                                </p>
                              </div>
                            ) : (
                              <p className="mt-2 text-xs text-muted-foreground">Not enough dated posts to compute weekday insight.</p>
                            )}
                          </div>
                        </div>
                      </div>
                    ) : null}

                    <div className="max-h-[420px] space-y-3 overflow-y-auto pr-1 preview-scroll">
                      {filteredPosts.length === 0 ? (
                        <p className="text-sm text-muted-foreground">No posts loaded yet.</p>
                      ) : (
                        filteredPosts.map((post) => (
                          <div
                            key={post.id}
                            className="w-full rounded-xl border border-border bg-card p-3 text-left transition hover:border-primary/60 hover:bg-primary/5"
                          >
                            {post.full_picture ? (
                              <div className="mb-3 overflow-hidden rounded-lg border border-border bg-muted/40">
                                {/* eslint-disable-next-line @next/next/no-img-element */}
                                <img
                                  src={post.full_picture}
                                  alt="Post thumbnail"
                                  className="h-40 w-full object-cover"
                                />
                              </div>
                            ) : (
                              <div className="mb-3 rounded-lg border border-dashed border-border bg-muted/30 px-3 py-2 text-xs text-muted-foreground">
                                No image attached to this post.
                              </div>
                            )}
                            <p className="line-clamp-3 text-sm">{post.message || "(No message body)"}</p>
                            <div className="mt-2 flex items-center justify-between gap-3 text-xs text-muted-foreground">
                              <span>{post.created_time ? new Date(post.created_time).toLocaleString() : "Unknown date"}</span>
                              <div className="flex items-center gap-3">
                                <span className="flex items-center gap-1">
                                  ❤ {post.likes?.summary.total_count ?? 0}
                                </span>
                                <span className="flex items-center gap-1">
                                  💬 {post.comments?.summary.total_count ?? 0}
                                </span>
                                <button
                                  type="button"
                                  onClick={() => copyPostText(post.message || "")}
                                  className="flex items-center gap-1 rounded px-1.5 py-0.5 hover:bg-muted transition"
                                  title="Copy text"
                                >
                                  <Copy className="h-3.5 w-3.5" />
                                </button>
                                <button
                                  type="button"
                                  onClick={() => applyPostTemplate(post)}
                                  className="rounded px-2 py-0.5 font-medium text-primary hover:bg-primary/10 transition"
                                >
                                  Use as template
                                </button>
                              </div>
                            </div>
                          </div>
                        ))
                      )}
                    </div>
                  </CardContent>
                </Card>
              </TabsContent>
            </Tabs>
          </div>

          <div>
            <Card className="sticky top-6">
              <CardHeader>
                <CardTitle>WYSIWYG Facebook Preview</CardTitle>
                <CardDescription>
                  Live rendering mirrors Facebook feed composition so you can publish with confidence.
                </CardDescription>
              </CardHeader>
              <CardContent>
                <FacebookPreview
                  pageName={pageName}
                  pageAvatarUrl={pageAvatarUrl}
                  message={message}
                  imageUrl={activePreviewImageUrl}
                  videoUrl={activePreviewVideoUrl}
                  scrapedLink={!activePreviewImageUrl && !activePreviewVideoUrl && scraped ? { title: scraped.title, description: scraped.description, sourceUrl: scraped.sourceUrl } : undefined}
                />
              </CardContent>
            </Card>
          </div>
        </div>
      </section>
      <Toaster toasts={toasts} dismiss={dismiss} />
    </main>
  );
}
