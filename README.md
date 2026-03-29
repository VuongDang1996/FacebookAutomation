# Facebook Automation Dashboard

A premium Next.js dashboard to scrape external content, fetch existing Facebook page posts, curate content with smart truncation cues, preview it in a Facebook-like card, and publish directly via Graph API.

## 1) Project Setup Commands

```bash
# Create app (if you are scaffolding from scratch)
npx create-next-app@latest . --typescript --tailwind --eslint --app --src-dir --import-alias "@/*"

# Install runtime dependencies
npm install playwright lucide-react @radix-ui/react-tabs class-variance-authority clsx tailwind-merge

# Install Playwright browser binary
npx playwright install chromium

# Start dev server
npm run dev
```

## 2) Tech Stack

- Frontend: Next.js App Router, React, TypeScript, Tailwind CSS
- UI: Shadcn-style components, Lucide icons
- Backend: Next.js API routes
- Scraper: Playwright (Chromium)
- Facebook: Graph API v19.0 endpoints

## 3) API Routes

- `POST /api/scrape`
  - Body: `{ "url": "https://example.com" }`
  - Returns: `title`, `imageUrl`, `description`, `sourceUrl`

- `POST /api/facebook/token-health`
  - Body: `{ "pageId": "...", "pageAccessToken": "..." }`
  - Returns traffic-light status (`green` / `red`) and message.

- `POST /api/facebook/fetch`
  - Body: `{ "pageId": "...", "pageAccessToken": "..." }`
  - Calls `/v19.0/{page-id}/posts?fields=message,full_picture,created_time`

- `POST /api/facebook/publish`
  - Body: `{ "pageId": "...", "pageAccessToken": "...", "message": "...", "imageUrl": "optional" }`
  - Uses `/feed` for text-only and `/photos` if image URL is provided.

## 4) Notes

- This project keeps page credentials in client state for quick prototyping.
- For production, move token handling to secure server-side storage and add auth.
- Facebook token validity and permissions depend on your app review status and page roles.

## 5) Scripts

```bash
npm run dev
npm run build
npm run start
npm run lint
npm run typecheck
```
