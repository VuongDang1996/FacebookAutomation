export function toTrimmedString(value: unknown) {
  if (typeof value !== "string") {
    return "";
  }

  return value.trim();
}

export function isValidHttpUrl(value: string) {
  try {
    const parsed = new URL(value);
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function validatePageId(pageId: string) {
  if (!pageId) {
    return { ok: false as const, reason: "Facebook Page ID is required." };
  }

  if (!/^\d{5,30}$/.test(pageId)) {
    return { ok: false as const, reason: "Facebook Page ID must be numeric." };
  }

  return { ok: true as const };
}

export function validateAccessToken(token: string) {
  if (!token) {
    return { ok: false as const, reason: "Facebook token is required." };
  }

  if (token.length < 16) {
    return { ok: false as const, reason: "Facebook token appears too short." };
  }

  return { ok: true as const };
}

export function validateMessageContent(message: string) {
  if (!message) {
    return { ok: false as const, reason: "Post message is required." };
  }

  if (message.length > 20000) {
    return { ok: false as const, reason: "Post message is too long (max 20000 characters)." };
  }

  return { ok: true as const };
}

export function validateOptionalImageUrl(imageUrl: string) {
  if (!imageUrl) {
    return { ok: true as const };
  }

  if (!isValidHttpUrl(imageUrl)) {
    return { ok: false as const, reason: "Image URL must be a full http/https link." };
  }

  return { ok: true as const };
}

export function validateOptionalVideoUrl(videoUrl: string) {
  if (!videoUrl) {
    return { ok: true as const };
  }

  if (!isValidHttpUrl(videoUrl)) {
    return { ok: false as const, reason: "Video URL must be a full http/https link." };
  }

  return { ok: true as const };
}

export function parseScheduledUnix(value?: string) {
  if (!value) {
    return { ok: true as const, unix: null as number | null };
  }

  const scheduledMs = new Date(value).getTime();
  if (Number.isNaN(scheduledMs)) {
    return { ok: false as const, reason: "Invalid schedule date/time format." };
  }

  const minAllowedMs = Date.now() + 60_000;
  if (scheduledMs < minAllowedMs) {
    return { ok: false as const, reason: "Schedule time must be at least 1 minute in the future." };
  }

  return { ok: true as const, unix: Math.floor(scheduledMs / 1000) };
}
