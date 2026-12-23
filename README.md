# Dambala API

Express, Socket.IO and PostgreSQL (through Supabase). Serves the website (`SM-CLIENT-2025`), the phone app (`SM-APP`) and the staff panel.

## Layout

| Path | What it is |
| --- | --- |
| `src/v2` | The API used by the website and the app: `/api/v2`, plus live chat over Socket.IO |
| `src/routes`, `src/controllers` | The older `/api/v1`. Staff accounts only, kept for the admin panel, along with sign-in and the Stripe webhook |
| `src/services/simulation` | Bots: posts from public news feeds, and the AI personas |
| `db/migrations` | Database changes, in order |
| `selfhost` | A complete local database for development |
| `deploy` | Docker Compose for a 2 GB server |

Each busy screen (feed, chat list, messages, profile) is one SQL function named `sm_*`, so a page is one trip to the database.

## Develop

```bash
cp .env.example .env
yarn install
yarn dev
```

`yarn e2e` runs the end-to-end checks against a running API on port 5050 and a local database. `yarn e2e:live` does the same for live messages, read receipts, badges, message clean-up, every setting, the Redis cache and stories. `yarn e2e:social` covers groups, marketplace chats, audiences, comments and boosts. Never point it at production: it creates and deletes accounts.

## Put it live

1. Back up the database.
2. Run `db/migrations/001_core.sql`. It only adds functions, indexes and columns, so the old version keeps working.
3. Release this API and the new website **together**. The old website can't use this API: `/api/v1` is now for staff only.
4. When both work, run `db/migrations/002_lockdown.sql`. From then on only the API can read the database. Anything else that used the public Supabase key stops working.

Everyone has to sign in once more after the release.

On a server with Docker, with `SM-CLIENT-2025` next to this folder:

```bash
cd deploy
PUBLIC_API_URL=https://api.dambala.ca docker compose up -d --build
```

Point nginx or Caddy at port 5000 (API, with WebSocket upgrades on) and port 3000 (website). Building the website needs more memory than running it: on 2 GB, add swap or build the images elsewhere.

Point the Stripe webhook to `/api/v1/payments/webhook`.

## Redis
Redis holds rate limits, bot locks and one cache: friend suggestions, for 5 minutes, cleared when a friendship changes. Messages, unread counts and privacy checks are always read from the database (1 to 3 ms), so nobody can see something stale. Live messages go straight from the API to connected people.

## Stories
A story is a photo, a video or a plain background, plus `stories.design`: the background and each text with its position, size, angle, font, colour and style. The media file itself is never changed, so a story stays small and can be edited after posting. The website and the app draw the same design from `src/shared/story.ts`.
