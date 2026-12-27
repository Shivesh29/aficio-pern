# Aficio (PERN Stack — TypeScript)

Full-stack music dossier, catalog, and social listening platform built with **PostgreSQL, Express.js (TypeScript), React 19, Node.js 22, Redis (`ioredis`), Socket.IO, and Docker**.

**Live Demo:** https://music.shivesh29.me

*(Companion Java 21 / Spring Boot 3 implementation: https://aficio.shivesh29.me)*

---

## Features

- **Music Catalog & Discovery:** Search and import artists/albums via MusicBrainz & Cover Art Archive, browse curated releases, track personal listening history, and resolve playback against a local indexed **12.6M-record LAION-DISCO** PostgreSQL catalog (`youtube_catalog`) with Redis caching.
- **Social Platform:** Ratings, album reviews, likes, comments, public/private curated lists, follow requests, and personalized activity feeds.
- **Real-Time Messaging & Notifications:** Live direct messages and notifications powered by **Socket.IO** with JWT-authenticated WebSocket handshakes and per-user rooms.
- **Authentication & Security:** Email/password auth (`BCrypt`), Google OAuth 2.0, TOTP 2FA, stateless HS256 JWTs in `HttpOnly` cookies, opaque **Listener Codes** for private profile sharing, Helmet headers, CORS controls, and Redis-backed rate limiting.

---

## Architecture

```
React 19 + Vite (Nginx)
        │  REST (/users, /albums, /artists, /tracks, /api/*)
        │  Socket.IO (/social-ws)
        ▼
Express.js + TypeScript (Node 22)
   ├── middleware/ (authMiddleware, rateLimitMiddleware, errorHandler)
   ├── modules/auth/      ──► PostgreSQL: auth_db    (pg Pool)
   ├── modules/catalog/   ──► PostgreSQL: catalog_db (pg Pool)
   └── modules/social/    ──► PostgreSQL: social_db  (pg Pool)
        │
        └──► Redis 7 (ioredis — caching & rate-limit counters)
```

---

## Tech Stack

| Layer | Technology |
| --- | --- |
| **Backend** | Node.js 22, Express.js 4, TypeScript, Zod, `pg` (node-postgres), Socket.IO |
| **Frontend** | React 19, TypeScript, Vite 8, `react-router-dom`, `socket.io-client` |
| **Data & Caching** | PostgreSQL 16 (3 isolated DBs, 28 SQL migrations), Redis 7 (`ioredis`) |
| **Auth & Security** | `jsonwebtoken`, `bcryptjs`, Google OAuth 2.0, TOTP 2FA, Helmet, CORS |
| **Infra & Deploy** | Docker Compose, Nginx reverse proxy, Let's Encrypt TLS (Certbot), Cloudflare, Azure Linux VM |

---

## Project Structure

```text
aficio-pern/
├── backend/
│   └── src/
│       ├── app.ts                    # Express middleware & router wiring
│       ├── server.ts                 # HTTP + Socket.IO server & graceful shutdown
│       ├── config/                   # env validation, 3 pg pools, Redis client
│       ├── db/migrate.ts             # Transactional SQL migration runner
│       ├── middleware/               # JWT auth, rate limiting, error handling
│       ├── modules/{auth,catalog,social}/  # routes -> service -> repository
│       └── ws/socket.ts              # Socket.IO server & JWT handshake auth
├── db/
│   ├── init-dbs.sh                   # Creates auth_db, catalog_db, social_db
│   └── migrations/{auth,catalog,social}/  # 28 SQL migration files
├── frontend/                         # React 19 + TypeScript SPA + Nginx configs
├── docker-compose.yml                # Local dev stack
└── docker-compose.azure.yml          # Production stack (Azure Linux VM + TLS)
```

---

## Local Quick Start (Docker)

1. Copy environment templates:
   ```bash
   cp .env.example .env
   cp frontend/.env.example frontend/.env
   ```
   Update `POSTGRES_PASSWORD` and `JWT_SECRET` in `.env` (and optionally `GOOGLE_CLIENT_ID` / `VITE_GOOGLE_CLIENT_ID` for Google Sign-In).

2. Start everything (PostgreSQL, Redis, migrations, Express API, Nginx frontend):
   ```bash
   docker compose up -d --build
   ```

3. Open the app:
   - **Frontend:** http://localhost:5175
   - **Backend API:** http://localhost:8085
   - **Health Check:** http://localhost:8085/health

### Running Backend Without Docker (Dev Mode)

```bash
docker compose up -d postgres redis
cd backend
npm install
npm run migrate
npm run dev
```

---

## Notes on Production Deployment

- Runs in production on an Azure Linux VM (`Standard_B2ats_v2`, 2 vCPU / 1 GiB RAM) using `docker-compose.azure.yml`, tuned Postgres (`shared_buffers=96MB`, `max_connections=40`), Redis (`maxmemory 48mb`), Nginx reverse proxy, and automated Certbot TLS renewal behind Cloudflare.
- Uses **parameterized SQL queries** (`$1`, `$2`) everywhere via `pg` pools and binds `trust proxy` to `1` so per-IP rate limiting reads real client IPs behind Cloudflare/Nginx.
