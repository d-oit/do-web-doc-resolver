# Web Doc Resolver UI

A Next.js web interface for [do-web-doc-resolver](../README.md) — resolves queries and URLs into compact, LLM-ready markdown via a free-first provider cascade.

## Quick Start

```bash
npm install
npm run dev
```

The app runs at [http://localhost:3000](http://localhost:3000).

## How to Use

### Resolving URLs

Enter any public URL to extract its content as markdown:

```text
https://docs.python.org
https://example.com
https://httpbin.org/html
```

The resolver runs through a cascade of providers:

1. **llms.txt** (free) — Structured docs from `/llms.txt` endpoint
2. **Jina Reader** (free) — Web-to-markdown conversion
3. **Scrim** (free, opt-in `DO_WDR_SCRIM_ENABLED=1`) — Local headless browser rendering; skipped on Vercel serverless
4. **Firecrawl** (requires API key) — Deep extraction with JS rendering
5. **Direct Fetch** (free) — Basic HTML extraction
6. **Mistral** (requires API key) — AI-powered browser extraction

### Resolving Queries

Enter a natural language search query:

```text
python async best practices
machine learning tutorials
latest AI research papers
```

The query cascade:

1. **Scrim Search** (free, opt-in `DO_WDR_SCRIM_ENABLED=1`) — Local headless browser search, no LLM or API key
2. **Exa MCP** (free) — Neural search via Model Context Protocol
3. **Serper** (requires API key) — Google search
4. **Tavily** (requires API key) — Comprehensive search
5. **DuckDuckGo** (free) — Search fallback
6. **Mistral** (requires API key) — AI-powered search fallback

### Using API Keys

Click **Settings** in the nav bar to add your API keys. Keys are stored locally in your browser's localStorage.

| Provider | Key Name | Get Key | Use Case |
|----------|----------|---------|----------|
| Serper | `serper_api_key` | [serper.dev](https://serper.dev) | Google search (2500 free credits) |
| Tavily | `tavily_api_key` | [tavily.com](https://tavily.com) | AI-optimized search |
| Exa | `exa_api_key` | [exa.ai](https://exa.ai) | Neural search |
| Firecrawl | `firecrawl_api_key` | [firecrawl.dev](https://firecrawl.dev) | JS-rendered pages (500 free/month) |
| Mistral | `mistral_api_key` | [mistral.ai](https://mistral.ai) | AI-powered search & browser fallback |

### Result Actions

After a successful resolution:

- **Copy** — Click the Copy button to copy markdown to clipboard
- **Clear** — Clear the result to start fresh
- **Stats** — See character and word count in the header

### Keyboard Shortcuts

- `Tab` — Navigate through form elements
- `Enter` — Submit the form when input is focused

## Environment Variables

| Variable | Required | Description | Default |
|---|---|---|---|
| `SERPER_API_KEY` | No | Google search via Serper | — |
| `BRAVE_API_KEY` | No | Brave Web Search (free monthly credits) | — |
| `MOJEEK_API_KEY` | No | Mojeek Search API | — |
| `TAVILY_API_KEY` | No | Tavily comprehensive search | — |
| `EXA_API_KEY` | No | Exa neural search | — |
| `FIRECRAWL_API_KEY` | No | Firecrawl deep extraction | — |
| `MISTRAL_API_KEY` | No | Mistral AI-powered fallback | — |
| `DO_WDR_SCRIM_ENABLED` | No | `1` enables the local Scrim JS renderer and Scrim-backed search (`scrim`/`scrim_search`); skipped on Vercel serverless (no Docker) | `0` |
| `DO_WDR_MISTRAL_ENABLED` | No | `1` adds Mistral WebSearch (LLM) to the default query cascade | `0` |
| `WEB_RESOLVER_MAX_CHARS` | No | Max characters in response | `8000` |
| `NEXT_PUBLIC_APP_URL` | No | Public URL of this app | — |
| `UPSTASH_REDIS_REST_URL` | No | Distributed rate-limit store (atomic shared counters across instances) | — |
| `UPSTASH_REDIS_REST_TOKEN` | No | Auth token for the store above | — |
| `RATE_LIMIT_TRUST_PROXY` | No | Trust `x-real-ip`/`x-forwarded-for` from a reverse proxy you control (`1`). On Vercel the platform headers are trusted automatically | off |
| `RATE_LIMIT_FAILURE_MODE` | No | Store-failure policy: `fail-closed` (blocks when the counter backend is down) or `fail-open` | `fail-closed` |
| `RATE_LIMIT_GLOBAL_MAX` | No | Shared global provider requests per minute (all clients) | `600` |

**Note**: All API keys are optional. The resolver works with free providers (Jina Reader, Wikipedia, DuckDuckGo, direct fetch). Scrim-backed free search and local JS rendering run only when `DO_WDR_SCRIM_ENABLED=1` and a Docker host with the sandbox in `scripts/sandbox/` is available; on Vercel serverless they are skipped.

### Scrim (opt-in, local)

When `DO_WDR_SCRIM_ENABLED=1` and `scrimAvailable()` is true (not `VERCEL=1` and
`scripts/sandbox/compose.yaml` present), the web runtime adds `scrim_search` first to
the query cascade and `scrim` after `jina` in the URL cascade. Both run
`docker compose -f scripts/sandbox/compose.yaml run --rm -T scrim ...` via
`web/lib/resolvers/scrim-sandbox.ts` with a curated environment, a 60s timeout and a
5 MiB output cap. `/api/key-status` reports `scrim` as a boolean.

- `scrim_search` renders DuckDuckGo HTML (`html.duckduckgo.com/html/?q=`) and falls back to
  DuckDuckGo Lite (`lite.duckduckgo.com/lite/?q=`), then formats results as Markdown.
- `scrim` renders a URL via `scrim fetch <url> --dump markdown`; results under
  `WEB_RESOLVER_MIN_CHARS` are discarded so the next provider runs.
- Mistral WebSearch (LLM) stays out of the default query cascade unless `DO_WDR_MISTRAL_ENABLED=1`.

Build the sandbox images once before enabling it:

```bash
docker compose -f scripts/sandbox/compose.yaml build
```

### Rate limiting

The paid-provider resolve path is rate limited in two layers: a cheap edge
pre-gate (`web/proxy.ts`) and the authoritative budget in the route handler,
which also applies a stricter per-client limit for deep-research runs and a
shared global provider ceiling. Counters live in a shared atomic store
(Upstash Redis REST) when configured; without it, a bounded in-memory adapter
runs per process — development/testing only, never a production abuse
boundary. Client identity comes from platform-set headers only
(`x-real-ip`, then `x-forwarded-for`), trusted exclusively on Vercel or when
`RATE_LIMIT_TRUST_PROXY=1`; user-supplied forwarding headers are never
authoritative, and identifiers are hashed before use.

## API Endpoint

### POST `/api/resolve`

Resolve a URL or query to markdown.

**Request:**

```json
{
  "query": "https://example.com",
  "serper_api_key": "optional",
  "tavily_api_key": "optional",
  "exa_api_key": "optional",
  "firecrawl_api_key": "optional",
  "mistral_api_key": "optional"
}
```

**Response:**

```json
{
  "markdown": "Example Domain\n\nThis domain is for use in..."
}
```

**Error Response:**

```json
{
  "error": "Failed to extract content from URL"
}
```

## Session & Data Privacy

The web UI has **no identity provider**: there are no accounts, and a session identifies a **browser, not a person**. All user-scoped state (saved records, history, analytics) is partitioned by an anonymous session.

### How sessions work

- The first API response sets an `ui-session` cookie containing a random session id plus an **HMAC-SHA256 signature computed server-side**. Clients cannot mint or alter valid session ids.
- Cookie attributes: `HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`, and a **7-day lifetime** that slides on every verified request (expired tokens are re-signed with the same id; forged or malformed cookies get a fresh empty session, never another principal's data).
- No API trusts a raw client-supplied session identifier, and no security decision relies on mere cookie presence.

### What each session can see

- `GET/POST/DELETE /api/records`, `GET/DELETE /api/records/{id}` and `GET/POST/DELETE /api/history` operate **only** on the verified caller's partition. List, search, insert, delete and clear never cross sessions.
- `GET /api/analytics` aggregates only the caller's records.

### Retention & deletion

- Records: in-memory, capped at `RECORDS_MAX_SIZE` (default 100) per session, expiring after `RECORDS_TTL_DAYS` (default 30). `DELETE /api/records` clears the caller's partition; `DELETE /api/records/{id}` deletes a single owned record.
- History: in-memory, capped at 100 entries per session, expiring after 90 days. `DELETE /api/history?id=…` deletes a single owned entry.

### Deployment limitation

Stores are **process-local and in-memory**. For multi-instance serverless deployments set `SESSION_SECRET` (32+ bytes) so every instance verifies tokens identically; until user-scoped state moves to a durable shared store, sessions and their data do not survive instance restarts or span instances.

## Available Scripts

| Script | Description |
|---|---|
| `npm run dev` | Start dev server with hot reload |
| `npm run build` | Production build |
| `npm start` | Start production server |
| `npm run lint` | Run ESLint |
| `npm run typecheck` | TypeScript type checking |
| `npm run test` | Run unit tests (Vitest) |
| `npm run test:watch` | Run tests in watch mode |
| `npm run test:coverage` | Run tests with coverage |
| `npm run test:e2e` | Run Playwright E2E tests |
| `npm run test:e2e:ui` | Run Playwright tests with UI |

## Server-Driven UI (SDUI)

Every page shell (`/`, `/help`, `/settings`), the error boundary and the 404 page render from a JSON page descriptor:

- **Descriptors** — `web/lib/sdui/descriptors/*.ts` define page and component trees as JSON nodes: `{ el, props, children }` for host elements, `{ c, props, children, slots }` for registered components, `{ each, as, children }` for loops, `{ text }` for text, `{ fragment }` for groups, and `when` for conditional rendering.
- **Expressions** — `web/lib/sdui/resolve.ts` resolves `$bind` (dotted state paths), `$action` (bound handlers), `$call` (helpers), `$ref` (React refs) and the operators `$if`, `$and`, `$or`, `$not`, `$eq`, `$ne`, `$gt`, `$lt`, `$includes`, `$length`, `$concat`. Props resolve recursively and `undefined` props are dropped.
- **Renderer** — `web/app/components/SduiRenderer.tsx` (`SduiRenderer` for `SduiPage`, `SduiNodeRenderer` for a node) walks the tree and maps component nodes through a registry. Unknown component names throw.
- **Types and schema** — `web/lib/sdui/types.ts` defines `SduiPage`/`SduiNode`; `web/lib/sdui/schema.ts` exposes JSON Schema `SDUI_PAGE_SCHEMA` and a Zod validator (`validateSduiPage`).
- **Components** — `web/app/components/*.tsx` keep their existing DOM, ARIA attributes, `data-testid`s and behavior; each one renders its descriptor through `SduiNodeRenderer` and supplies state, actions, helpers and refs from its React state/handlers. `ProfileCombobox`, `History`, `Sidebar`, `MainContent`, `MainHeader`, `MetadataBar`, `ResultCard`, `SearchSection`, `SourceLinks` and `KeyboardShortcutsModal` are all SDUI-rendered.
- **Pages** — `web/app/page.tsx`, `web/app/help/page.tsx` and `web/app/settings/page.tsx` are server components that pass the JSON descriptor as a prop to their client renderer (`HomeClient`, `SduiPageView`, `SettingsClient`). `/api/ui` serves the descriptors and the schema: `GET /api/ui` lists pages + schema, `GET /api/ui?page=home|help|settings` returns a descriptor.

Descriptors are static page trees; runtime values flow through bindings from client state, so server and client share one rendering contract.

## Tech Stack

- **Next.js 15** — App Router, server components
- **React 19** — UI framework
- **Tailwind CSS v4** — CSS-first configuration in `globals.css`
- **TypeScript** — strict mode
- **Vitest** — Unit testing
- **Playwright** — E2E testing
- **Vercel Speed Insights** — performance monitoring

## Image Optimization Policy

The Next.js Image optimizer has **no remote hosts allowlisted** (`images.remotePatterns` is
empty in `next.config.mjs`). User-content images (e.g. images inside resolved pages) render
as plain `<img>` URLs in the browser and are never fetched through the server-side optimizer,
which keeps arbitrary — potentially private — hosts out of the server's outbound request
surface.

If a product-required asset host ever appears, add an explicit `protocol` + `hostname`
pattern (never a wildcard) to `images.remotePatterns` with a one-line rationale in
`next.config.mjs`, and update `tests/next-config.test.ts` to cover the new host. The test
suite rejects wildcard hostnames, non-HTTPS schemes, and loopback/metadata hosts.

## Deployment

Deployed via [Vercel](https://vercel.com) Git integration — push to `main` and Vercel auto-builds and deploys.

**Live URL**: <https://web-eight-ivory-29.vercel.app>

### Local Testing (Vercel CLI)

```bash
cd web
vercel link          # One-time: link to project
vercel pull --yes    # Pull env vars locally
vercel dev           # Local dev server
vercel build --prod  # Verify production build
```

### Vercel Configuration

- **API Routes**: Configured with 60s max duration for long-running resolver operations
- **Security Headers**: X-Content-Type-Options, X-Frame-Options, X-XSS-Protection, Referrer-Policy
- **API Keys**: Should be marked as "Sensitive" in Vercel dashboard for security

## Project Structure

```text
web/
├── app/
│   ├── layout.tsx        # Root layout (fonts, metadata, SpeedInsights)
│   ├── page.tsx          # Home page (resolver form + settings)
│   ├── api/resolve/
│   │   └── route.ts      # API endpoint with provider cascade
│   ├── help/
│   │   └── page.tsx      # Help / FAQ page
│   └── globals.css       # Tailwind v4 config + theme tokens
├── tests/
│   ├── api/              # Unit tests (Vitest)
│   └── e2e/              # Playwright E2E tests
├── playwright.config.ts
├── vitest.config.ts
├── postcss.config.mjs
├── next.config.mjs
├── vercel.json
└── package.json
```

## Troubleshooting

| Issue | Solution |
|-------|----------|
| "Failed to fetch" | Backend not reachable. Check `NEXT_PUBLIC_RESOLVER_URL` or run locally |
| Empty results | Site may block automated fetching. Add Firecrawl API key for JS rendering |
| Slow responses | Cascade tries multiple providers. Add API keys to skip slower fallbacks |
| Rate limited | Wait and retry, or add alternative API keys |
