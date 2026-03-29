import { Clock3, Globe2, ThumbsUp, MessageCircle, Share2 } from "lucide-react";

interface FacebookPreviewProps {
  pageName: string;
  pageAvatarUrl?: string;
  message: string;
  imageUrl?: string;
  videoUrl?: string;
  createdAt?: string;
  scrapedLink?: { title: string; description: string; sourceUrl: string };
}

function renderMessage(text: string) {
  if (!text) return null;
  const parts = text.split(/(#\w+|@\w+)/g);
  return parts.map((part, i) =>
    /^[#@]/.test(part) ? (
      <span key={i} className="font-medium text-[#1877f2]">
        {part}
      </span>
    ) : (
      part
    )
  );
}

export function FacebookPreview({
  pageName,
  pageAvatarUrl,
  message,
  imageUrl,
  videoUrl,
  createdAt,
  scrapedLink
}: FacebookPreviewProps) {
  return (
    <div className="mx-auto w-full max-w-[520px] overflow-hidden rounded-xl border border-[#d8dfea] bg-white shadow-sm">
      <div className="flex items-center gap-3 px-4 pt-4">
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={pageAvatarUrl || "https://placehold.co/80x80/png"}
          alt={pageName}
          className="h-10 w-10 rounded-full border object-cover"
        />
        <div>
          <p className="text-[15px] font-semibold text-[#1c1e21]">{pageName}</p>
          <p className="flex items-center gap-1 text-xs text-[#65676b]">
            {createdAt ? new Date(createdAt).toLocaleString() : "Just now"}
            <Clock3 className="h-3 w-3" />
            <Globe2 className="h-3 w-3" />
          </p>
        </div>
      </div>

      <div className="px-4 pb-3 pt-2">
        <p className="whitespace-pre-wrap break-words text-[15px] leading-[1.33] text-[#1c1e21]">
          {message ? renderMessage(message) : (
            <span className="text-[#65676b]">Your post preview appears here...</span>
          )}
        </p>
      </div>

      {videoUrl ? (
        <div className="relative aspect-video w-full bg-[#0f1115]">
          <video src={videoUrl} controls className="absolute inset-0 h-full w-full object-contain" />
        </div>
      ) : imageUrl ? (
        <div className="relative aspect-[1.91/1] w-full bg-[#f0f2f5]">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={imageUrl} alt="Post preview" className="absolute inset-0 h-full w-full object-cover" />
        </div>
      ) : scrapedLink ? (
        <div className="border-t border-[#ced0d4] bg-[#f0f2f5]">
          <div className="px-3 py-2.5">
            <p className="break-all text-[11px] uppercase tracking-wide text-[#65676b]">
              {(() => { try { return new URL(scrapedLink.sourceUrl).hostname.replace("www.", ""); } catch { return scrapedLink.sourceUrl; } })()}
            </p>
            <p className="mt-0.5 line-clamp-2 text-[14px] font-semibold leading-tight text-[#1c1e21]">
              {scrapedLink.title}
            </p>
            {scrapedLink.description ? (
              <p className="mt-0.5 line-clamp-2 text-[13px] text-[#65676b]">
                {scrapedLink.description}
              </p>
            ) : null}
          </div>
        </div>
      ) : null}

      <div className="px-4 py-2 text-xs text-[#65676b]">0 reactions</div>
      <div className="mx-3 h-px bg-[#ced0d4]" />
      <div className="grid grid-cols-3 px-2 py-1 text-[14px] text-[#65676b]">
        <button className="flex items-center justify-center gap-1 rounded-md py-2 hover:bg-[#f2f3f5]">
          <ThumbsUp className="h-4 w-4" /> Like
        </button>
        <button className="flex items-center justify-center gap-1 rounded-md py-2 hover:bg-[#f2f3f5]">
          <MessageCircle className="h-4 w-4" /> Comment
        </button>
        <button className="flex items-center justify-center gap-1 rounded-md py-2 hover:bg-[#f2f3f5]">
          <Share2 className="h-4 w-4" /> Share
        </button>
      </div>
    </div>
  );
}
