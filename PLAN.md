# Aficio PERN Migration Plan

Standalone PERN (**PostgreSQL + Express.js + React + Node.js**) version of Aficio.
Your original Java/Spring Boot repository (`../aficio`) stays **100% untouched**.

---

## Architecture Overview

Instead of 4 JVM containers (`api-gateway`, `auth-service`, `catalog-service`, `social-service` totaling ~1.1 GB JVM heap), the PERN backend is **1 Express Modular Monolith** + **React SPA** + **PostgreSQL** + **Redis**:

- `frontend/` — Copied from `../aficio/frontend` (React 19 + TypeScript + Vite). Only the STOMP WebSocket client needs swapping to `socket.io-client` (or native `ws`).
- `backend/` — Single Node.js + Express server organized into 3 clean modules matching the exact existing gateway routes:
  - `src/modules/auth` — `/users/**`, `/auth/**`
  - `src/modules/catalog` — `/albums/**`, `/artists/**`, `/tracks/**`, `/catalog/**`, `/musicbrainz/**`
  - `src/modules/social` — `/api/reviews/**`, `/api/lists/**`, `/api/users/**`, `/api/messages/**`, `/api/notifications/**`, `/api/feed/**`
  - `src/ws` — Real-time DMs & notifications (`/social-ws`, `/notification-ws`) using Socket.IO + Redis adapter (replacing STOMP)
- `db/migrations/` — Reuses the existing PostgreSQL schemas (`auth_db` V1–V8, `catalog_db` V1–V7, `social_db` V1–V13).

---

## Phased Build Plan (6 Phases)

### Phase 1 — Repo & Dev Foundation (Day 1)
- Copy React `frontend/` into `aficio-pern/frontend` (excluding `node_modules` & `dist`).
- Initialize `backend/` (Express + `pg` + `ioredis` + `cookie-parser` + `cors` + `helmet`).
- Create standalone `docker-compose.yml` (`postgres:16-alpine`, `redis:7-alpine`, `backend`, `frontend` Nginx) using separate container names/ports so it never collides with Java `aficio`.
- Verify `/health` + Postgres connection pools (`auth_db`, `catalog_db`, `social_db`) + Redis ping.

### Phase 2 — Auth Module (`auth-service` parity) (Day 2)
- Port `UserController`, `JwtService`, `JwtAuthenticationFilter`, `GoogleAuthService`, `AesGcmEncryptionService`, `EmailService`, `TelegramNotificationService`, and `RateLimitFilter` / `RateLimitService`.
- Endpoints (`/users/**`, `/auth/**`): signup, email verification, login (`HttpOnly` JWT cookie), logout, `/me`, profile & listener settings, Google OAuth, TOTP 2FA setup/verify, Resend emails, non-blocking Telegram signup/activity alerts, Redis IP rate-limiting.

### Phase 3 — Catalog Module (`catalog-service` parity) (Days 3–4)
- Port `CatalogController`, `AlbumController`, `ArtistController`, `TrackController`, `MusicBrainzController`.
- Endpoints (`/albums/**`, `/artists/**`, `/tracks/**`, `/catalog/**`, `/musicbrainz/**`): catalog search & filtering across the LAION-DISCO / Discogs tables, Redis response caching (`<3ms` hits, 1h TTL), MusicBrainz lookups, and YouTube track matching/caching.
- Match exact camelCase JSON response shapes expected by `frontend/src/api/client.ts`.

### Phase 4 — Social Module + Real-Time WebSockets (`social-service` parity) (Days 5–6)
- Port `ReviewController`, `CollectionController` (lists), `SocialController` (follows/profiles), `ActivityController` (feed), `MessageController`, `NotificationController`, and `DmWebSocketController`.
- Endpoints (`/api/reviews/**`, `/api/lists/**`, `/api/users/**`, `/api/messages/**`, `/api/notifications/**`, `/api/feed/**`).
- Replace STOMP (`stompjs`) with `socket.io` + Redis Pub/Sub (backed by `socket.io-client` in React `MessagesPage.tsx` / `Navbar.tsx`).

### Phase 5 — End-to-End Verification & Cleanup (Day 6–7)
- Click-through test every React screen against Express (`AuthModal`, `CatalogPage`, `AlbumDetailPage`, `ArtistPage`, `SearchImportPage`, `ActivityFeedPage`, `ListsPage`, `MessagesPage`, `ProfilePage`, `SettingsPage`, `VerifyEmailPage`).
- Add clean README + architecture diagram + automated API smoke tests.
- Push to a separate GitHub repo (`aficio-pern`).

### Phase 6 — AWS Deployment (~$0 with Free Tier / $100 Credits) (Day 7)
- Provision AWS EC2 (`t3.small` or `t3.micro` in `ap-south-1` Mumbai) + Security Groups (80/443/22 only, no NAT Gateway or public RDS).
- Optional: move Postgres onto AWS RDS (`db.t4g.micro`, private VPC) if you want managed RDS on your resume.
- Load dataset, configure Nginx + Let's Encrypt SSL on a separate subdomain (e.g., `app.shivesh29.me`), keeping `aficio.shivesh29.me` untouched on Azure.
