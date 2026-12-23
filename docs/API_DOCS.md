# Relay (WebDoMa) API Documentation

Complete HTTP API reference for building clients (CLI tools, desktop/mobile apps, browser extensions, or local player daemons) against Relay and the local Aemond daemon.

---

## Table of Contents

1. [Base URLs](#base-urls)
2. [Authentication](#authentication)
   - [Bearer Token Auth](#bearer-token-auth)
   - [Session Cookie Auth](#session-cookie-auth)
   - [Endpoint Auth Support Matrix](#endpoint-auth-support-matrix)
3. [Common Conventions](#common-conventions)
   - [ETag Caching](#etag-caching)
   - [Concurrency Locks (`409 Conflict`)](#concurrency-locks-409-conflict)
4. [Authentication & User Settings](#authentication--user-settings)
5. [OAuth 2.0 & MCP](#oauth-20--mcp)
6. [TorBox Accounts & Sync](#torbox-accounts--sync)
7. [Library & Files](#library--files)
8. [Streaming, Progress & Next Episode](#streaming-progress--next-episode)
9. [Torrent Search, Cache & Management](#torrent-search-cache--management)
10. [Metadata](#metadata)
11. [Request Cancellation](#request-cancellation)
12. [Aemond Local Daemon API (`localhost:9070`)](#aemond-local-daemon-api-localhost9070)
13. [Common Client Workflows](#common-client-workflows)

---

## Base URLs

| Service | Default Local URL | Notes |
| --- | --- | --- |
| **Relay Server** | `http://localhost:3000` (dev) / `http://localhost:9069` (`bun run start`) | Or your `PUBLIC_URL` / hosted origin |
| **Aemond Daemon** | `http://localhost:9070` | Local player launcher & mpv progress reporter (override port with `AEMOND_PORT` / `PORT`) |

---

## Authentication

Relay supports two authentication mechanisms:

### Bearer Token Auth

Send an `Authorization` header on each request:

```http
Authorization: Bearer <token>
```

Two Bearer token formats are accepted:

1. **MCP API Key**: `<userId>:<hmac_sha256_hex>`
   - Long-lived per-user key derived from `SESSION_SECRET`.
   - Available in the Relay web UI under **Settings** (`/settings`) or via `GET /api/auth/settings`.
   - Recommended for scripts, CLI tools, and the Aemond daemon (`MCP_API_KEY` in Aemond's `.env`).
2. **OAuth 2.0 Access Token**: `oauth:<userId>:<expiresAt>:<hmac_sha256_hex>`
   - Issued by `POST /api/oauth/token` with a **30-day** expiration (`2592000` seconds).
   - Recommended for third-party clients (Raycast, MCP clients, mobile/desktop apps).

### Session Cookie Auth

`POST /api/auth/login` and `POST /api/auth/register` set an encrypted `httpOnly` `iron-session` cookie named `doma-session` (30-day `maxAge`, `sameSite: "lax"`).

### Endpoint Auth Support Matrix

| Endpoint Group | Endpoints | Auth Accepted |
| --- | --- | --- |
| Auth | `/api/auth/login`, `/api/auth/register`, `/api/auth/logout` | Public (login/register set `doma-session`) |
| Auth / Settings | `GET /api/auth/me` | Bearer OR `doma-session` |
| Auth / Settings | `GET /api/auth/settings`, `POST /api/auth/settings` | `doma-session` only |
| OAuth Discovery & Token | `/.well-known/*`, `/api/oauth/register`, `/api/oauth/token` | Public / PKCE |
| OAuth Authorize | `GET /api/oauth/authorize` | `doma-session` (redirects to `/login` if missing) |
| MCP | `POST/GET/DELETE /api/mcp` | Bearer only |
| Accounts | `GET /api/accounts` | Bearer OR `doma-session` |
| Accounts | `POST /api/accounts`, `DELETE /api/accounts` | `doma-session` only |
| Sync | `POST /api/sync` | Bearer OR `doma-session` |
| Library | `GET /api/library/movies`, `/tv`, `/tv/[showTitle]`, `/other`, `/continue-watching`, `POST /continue-watching/complete` | Bearer OR `doma-session` |
| Library / Files | `POST /api/library/continue-watching/hide`, `GET /api/files` | `doma-session` only |
| Streaming & Progress | `POST /api/cdn-link`, `GET /api/progress`, `POST /api/progress`, `POST /api/next-episode` | Bearer OR `doma-session` |
| Remote Control | `GET /api/remote-control` | `doma-session` only |
| Search, Torrents, Metadata, Cancel | `/api/search`, `/api/torrent/*`, `/api/metadata`, `/api/cancel` | `doma-session` only *(except `GET /api/metadata`)* |

---

## Common Conventions

- **Content-Type**: JSON endpoints expect `Content-Type: application/json` and return `application/json`.
- **Error Responses**: Most endpoints return `{ "error": "..." }` (auth/account endpoints often return `{ "success": false, "error": "..." }`) with appropriate `4xx`/`5xx` HTTP status codes.

### ETag Caching

These library read endpoints support conditional GETs via `ETag` / `If-None-Match`:
- `GET /api/library/movies`
- `GET /api/library/tv`
- `GET /api/library/tv/[showTitle]`
- `GET /api/library/other`

Save the `Etag` response header and pass it as `If-None-Match` on subsequent requests. When the user's library has not changed (`accounts.last_updated_at` / `last_synced_at`), the server returns **`304 Not Modified`** with an empty body.

### Concurrency Locks (`409 Conflict`)

Heavy or serialized operations acquire an in-memory lock scoped to the user (or TorBox account). If an identical lock is active, the endpoint returns `409 Conflict`:

- `POST /api/cdn-link` and `POST /api/next-episode` share lock `${userId}:cdn` (serialized per user).
- `POST /api/sync` acquires `account:${accountId}:sync` and `user:${userId}:sync`.
- `GET /api/search` replaces any existing `${userId}:search` (or `${userId}:search:${searchId}`) lock.
- `GET/POST /api/torrent/check-cache` acquires `${userId}:torrent:check-cache`.
- `POST /api/torrent/create` and `/api/torrent/create-multiple` acquire `${userId}:torrent:create`.

---

## Authentication & User Settings

### `POST /api/auth/register`

Creates a new Relay user account and sets the `doma-session` cookie.

- **Auth**: Public
- **Request Body**:
  ```json
  {
    "username": "alice",
    "password": "strongpassword"
  }
  ```
  - `username`: string, 3–50 chars
  - `password`: string, 8–100 chars
- **Responses**:
  - `200`: `{ "success": true, "accounts": [] }`
  - `400`: Validation error
  - `409`: `{ "success": false, "error": "Username already taken" }`

---

### `POST /api/auth/login`

Authenticates a Relay user and sets the `doma-session` cookie.

- **Auth**: Public
- **Request Body**:
  ```json
  {
    "username": "alice",
    "password": "strongpassword"
  }
  ```
- **Responses**:
  - `200`:
    ```json
    {
      "success": true,
      "accounts": [
        {
          "id": 1,
          "torbox_email": "user@example.com",
          "is_active": true,
          "last_synced_at": "2026-12-23T06:00:00Z",
          "last_updated_at": "2026-12-23T06:00:00Z"
        }
      ]
    }
    ```
  - `400`: Validation error
  - `401`: `{ "success": false, "error": "Invalid username or password" }`

---

### `POST /api/auth/logout`

Destroys the current `doma-session` cookie.

- **Auth**: None required
- **Responses**:
  - `200`: `{ "success": true }`

---

### `GET /api/auth/me`

Returns the authenticated user's username. Useful for verifying a Bearer token or session.

- **Auth**: Bearer OR `doma-session`
- **Responses**:
  - `200`: `{ "success": true, "username": "alice" }`
  - `401`: `{ "success": false, "error": "Not authenticated" }`
  - `404`: `{ "success": false, "error": "User not found" }`

---

### `GET /api/auth/settings`

Returns player preferences and the user's `mcpApiKey`.

- **Auth**: `doma-session` only
- **Responses**:
  - `200`:
    ```json
    {
      "playerProtocol": "mpv",
      "customTemplate": "",
      "mcpApiKey": "1:a1b2c3..."
    }
    ```
  - `401`: `{ "error": "Not authenticated" }`

---

### `POST /api/auth/settings`

Updates preferred media player protocol and optional custom URL template.

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "playerProtocol": "mpv",
    "customTemplate": "myplayer://{url}"
  }
  ```
  - `playerProtocol`: one of `"vlc"`, `"iina"`, `"mpv"`, `"potplayer"`, `"infuse"`, `"custom"`
  - `customTemplate`: optional string (max 500 chars); required if `playerProtocol === "custom"`. Must be a valid non-`javascript:`/`data:`/`vbscript:` scheme containing `{url}`.
- **Responses**:
  - `200`: `{ "success": true, "playerProtocol": "mpv", "customTemplate": "" }`
  - `400` / `401` / `404`

---

## OAuth 2.0 & MCP

Relay implements OAuth 2.0 Authorization Code flow with **PKCE (`S256`)** and **Dynamic Client Registration (DCR)** so external clients (like Raycast or MCP clients) can authenticate without asking users to copy-paste secrets.

### `GET /.well-known/oauth-authorization-server`

OAuth 2.0 Authorization Server Metadata (RFC 8414).

- **Response (`200`)**:
  ```json
  {
    "issuer": "https://relay.example.com",
    "authorization_endpoint": "https://relay.example.com/api/oauth/authorize",
    "token_endpoint": "https://relay.example.com/api/oauth/token",
    "registration_endpoint": "https://relay.example.com/api/oauth/register",
    "response_types_supported": ["code"],
    "grant_types_supported": ["authorization_code"],
    "code_challenge_methods_supported": ["S256"],
    "token_endpoint_auth_methods_supported": ["none", "client_secret_post"],
    "scopes_supported": ["mcp"]
  }
  ```

### `GET /.well-known/oauth-protected-resource`

OAuth 2.0 Protected Resource Metadata (RFC 9728).

- **Response (`200`)**:
  ```json
  {
    "resource": "https://relay.example.com/api/mcp",
    "authorization_servers": ["https://relay.example.com"],
    "scopes_supported": ["mcp"],
    "bearer_methods_supported": ["header"]
  }
  ```

### `POST /api/oauth/register`

Dynamic Client Registration endpoint.

- **Request Body** (all fields optional):
  ```json
  {
    "client_name": "My Relay Client",
    "redirect_uris": ["http://127.0.0.1:43210/callback"]
  }
  ```
- **Response (`201`)**: Returns `client_id`, `client_secret`, `client_id_issued_at`, `client_secret_expires_at` (`0`), `client_name`, `redirect_uris`, `grant_types`, `response_types`, `token_endpoint_auth_method` (`"none"`).

### `GET /api/oauth/authorize`

Starts the PKCE authorization flow in a browser. If the user is not logged in, redirects to `/login?redirect=...`. Once logged in, mints a single-use 5-minute authorization `code` and redirects to `redirect_uri?code=...&state=...`.

- **Query Parameters**:
  - `response_type`: must be `"code"`
  - `redirect_uri`: required callback URL
  - `code_challenge`: required PKCE S256 challenge (`base64url(sha256(code_verifier))`)
  - `code_challenge_method`: must be `"S256"`
  - `client_id`: optional (defaults to `"claude"`)
  - `state`: optional CSRF state echoed back on redirect

### `POST /api/oauth/token`

Exchanges a PKCE authorization `code` for a 30-day Bearer `access_token`.

- **Content-Type**: `application/x-www-form-urlencoded` OR `application/json`
- **Parameters**:
  - `grant_type`: must be `"authorization_code"`
  - `code`: authorization code from `/api/oauth/authorize`
  - `code_verifier`: PKCE verifier matching `code_challenge`
  - `redirect_uri`: must match original `redirect_uri` if provided
- **Response (`200`)**:
  ```json
  {
    "access_token": "oauth:1:1798000000:...",
    "token_type": "Bearer",
    "expires_in": 2592000,
    "scope": "mcp"
  }
  ```
- **Response (`400`)**: `{ "error": "invalid_grant" | "invalid_request" | "unsupported_grant_type", "error_description": "..." }`

### `POST | GET | DELETE /api/mcp`

Streamable HTTP MCP server endpoint (`@modelcontextprotocol/sdk`).

- **Auth**: Bearer token required (`401` with `WWW-Authenticate` header on failure).
- **Headers**:
  - `Authorization: Bearer <token>`
  - `Accept: application/json, text/event-stream` (auto-normalized if omitted)
  - `Mcp-Session-Id`: required for `GET`, `DELETE`, and subsequent `POST` requests after initialization.
- **Available MCP Tools**:
  `list_accounts`, `sync_library`, `list_movies`, `list_tv_shows`, `get_tv_show_details`, `list_other_files`, `get_continue_watching`, `get_next_episode`, `search_torrents`, `check_torrent_cache`, `add_torrent`, `get_stream_link`, `play_media`.

---

## TorBox Accounts & Sync

### `GET /api/accounts`

Lists all TorBox accounts linked to the authenticated user.

- **Auth**: Bearer OR `doma-session`
- **Response (`200`)**:
  ```json
  {
    "accounts": [
      {
        "id": 1,
        "torbox_email": "user@example.com",
        "is_active": true,
        "last_synced_at": "2026-12-23T06:00:00Z",
        "last_updated_at": "2026-12-23T06:00:00Z",
        "is_syncing": false
      }
    ]
  }
  ```

---

### `POST /api/accounts`

Links a TorBox account (validates credentials against TorBox, encrypts password at rest, and runs an initial sync).

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "torbox_email": "user@example.com",
    "torbox_password": "torbox-password"
  }
  ```
- **Responses**:
  - `200`: `{ "success": true, "account": { "id": 1, "torbox_email": "...", "is_active": true, "last_synced_at": "...", "last_updated_at": "..." } }`
  - `400`: Validation error
  - `401`: Invalid TorBox credentials
  - `409`: `{ "success": false, "error": "This TorBox account is already added" }`
  - `429`: TorBox rate limit

---

### `DELETE /api/accounts?account_id=<id>`

Unlinks/deletes a TorBox account for the authenticated user.

- **Auth**: `doma-session` only
- **Query Params**: `account_id` (required integer)
- **Responses**:
  - `200`: `{ "success": true }`
  - `400`: Missing `account_id`
  - `404`: Account not found or access denied
  - `409`: Cannot delete account while a sync is in progress

---

### `POST /api/sync`

Syncs a TorBox account's torrent/file list with Relay's local SQLite cache and resolves TMDB metadata.

- **Auth**: Bearer OR `doma-session`
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "force_full_sync": false
  }
  ```
  - `account_id`: positive integer (required)
  - `force_full_sync`: optional boolean (default `false`)
- **Responses**:
  - `200`:
    ```json
    {
      "success": true,
      "files_synced": 42,
      "files_added": 3,
      "files_modified": 0,
      "files_deleted": 1
    }
    ```
  - `400`: `{ "error": "Invalid account_id" }`
  - `401`: Not authenticated
  - `404`: Account not found or access denied
  - `409`: Sync already in progress (account or user lock)

---

## Library & Files

### `GET /api/library/movies`

Returns all movies in the user's synced library along with watch progress. Supports `If-None-Match` ETag caching.

- **Auth**: Bearer OR `doma-session`
- **Query Params**:
  - `account_id` (optional integer): filter by a single TorBox account
- **Response (`200`)**:
  ```json
  {
    "items": [
      {
        "id": 101,
        "account_id": 1,
        "torrent_id": 12345,
        "file_id": 0,
        "remote_path": "Inception.2010/Inception.2010.mkv",
        "filename": "Inception.2010.mkv",
        "short_name": "Inception.2010.mkv",
        "size": 8589934592,
        "sizeFormatted": "8.00 GB",
        "mime_type": "video/x-matroska",
        "tmdb_id": 27205,
        "title": "Inception",
        "year": "2010",
        "poster_url": "https://image.tmdb.org/t/p/w500/...",
        "backdrop_url": "https://image.tmdb.org/t/p/w1280/...",
        "overview": "...",
        "synced_at": "2026-12-23T06:00:00Z",
        "percent": 42,
        "completed": false
      }
    ]
  }
  ```

---

### `GET /api/library/tv`

Returns grouped TV shows in the user's library with season and episode counts. Supports `If-None-Match` ETag caching.

- **Auth**: Bearer OR `doma-session`
- **Query Params**:
  - `account_id` (optional integer): filter by TorBox account
- **Response (`200`)**:
  ```json
  {
    "shows": [
      {
        "show_title": "The Sopranos",
        "tmdb_id": 1398,
        "poster_url": "https://image.tmdb.org/t/p/w500/...",
        "backdrop_url": "https://image.tmdb.org/t/p/w1280/...",
        "overview": "...",
        "season_count": 6,
        "episode_count": 86,
        "start_year": "1999"
      }
    ]
  }
  ```

---

### `GET /api/library/tv/[showTitle]`

Returns show metadata and all episodes grouped by season. `showTitle` should be URL-encoded. Supports `If-None-Match` ETag caching.

- **Auth**: Bearer OR `doma-session`
- **Response (`200`)**:
  ```json
  {
    "show": {
      "showTitle": "The Sopranos",
      "posterUrl": "https://image.tmdb.org/t/p/w500/...",
      "backdropUrl": "https://image.tmdb.org/t/p/w1280/...",
      "overview": "...",
      "tmdbId": 1398
    },
    "seasons": [
      {
        "seasonNumber": 1,
        "episodes": [
          {
            "id": 201,
            "account_id": 1,
            "torrent_id": 54321,
            "file_id": 0,
            "remote_path": "Sopranos/S01E01.mkv",
            "filename": "S01E01.mkv",
            "short_name": "S01E01.mkv",
            "size": 1200000000,
            "sizeFormatted": "1.12 GB",
            "mime_type": "video/x-matroska",
            "season_number": 1,
            "episode_number": 1,
            "episode_end_number": null,
            "episode_title": "Pilot",
            "episode_overview": "...",
            "still_url": "https://image.tmdb.org/t/p/w500/...",
            "torrent_name": "The Sopranos Complete",
            "percent": 100,
            "completed": true
          }
        ]
      }
    ]
  }
  ```
- **Response (`404`)**: `{ "error": "Show not found" }`

---

### `GET /api/library/other`

Returns uncategorized / non-movie / non-TV files. Supports `If-None-Match` ETag caching.

- **Auth**: Bearer OR `doma-session`
- **Query Params**:
  - `account_id` (optional integer): filter by TorBox account
- **Response (`200`)**:
  ```json
  {
    "items": [
      {
        "id": 301,
        "account_id": 1,
        "torrent_id": 999,
        "file_id": 0,
        "remote_path": "Clip/video.mp4",
        "filename": "video.mp4",
        "short_name": "video.mp4",
        "size": 104857600,
        "sizeFormatted": "100.00 MB",
        "mime_type": "video/mp4",
        "percent": 0,
        "completed": false
      }
    ]
  }
  ```

---

### `GET /api/library/continue-watching`

Returns up to 5 items combining in-progress media and "up next" TV episodes (`up_next: true`).

- **Auth**: Bearer OR `doma-session`
- **Response (`200`)**:
  ```json
  {
    "items": [
      {
        "account_id": 1,
        "torrent_id": 54321,
        "file_id": 1,
        "title": "The Sopranos",
        "filename": "S01E02.mkv",
        "media_type": "tv",
        "show_title": "The Sopranos",
        "season_number": 1,
        "episode_number": 2,
        "episode_title": "46 Long",
        "poster_url": "https://...",
        "backdrop_url": "https://...",
        "year": "1999",
        "position_seconds": 0,
        "duration_seconds": null,
        "percent": 0,
        "last_updated": "2026-12-23T06:00:00Z",
        "up_next": true
      }
    ]
  }
  ```

---

### `POST /api/library/continue-watching/complete`

Marks a file as completed (`completed = 1`, `position_seconds = 0`). For TV shows, this causes the next episode to appear as an `up_next` card in Continue Watching.

- **Auth**: Bearer OR `doma-session`
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0
  }
  ```
- **Responses**:
  - `200`: `{ "ok": true }`
  - `400` / `401` / `403`

---

### `POST /api/library/continue-watching/hide`

Hides an item from the Continue Watching row (`hidden = 1`).

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0
  }
  ```
- **Responses**:
  - `200`: `{ "ok": true }`
  - `400` / `401` / `403`

---

### `GET /api/files`

Returns a flat sorted list of files for a single account (defaults to the user's first linked account).

- **Auth**: `doma-session` only
- **Query Params**: `account_id` (optional integer)
- **Response (`200`)**: `{ "items": FileItem[], "currentPath": "/", "breadcrumbs": [{ "name": "Home", "path": "/" }] }`

---

## Streaming, Progress & Next Episode

### `POST /api/cdn-link`

Generates a direct TorBox CDN streaming/download URL for a specific file.

- **Auth**: Bearer OR `doma-session`
- **Lock**: `${userId}:cdn`
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0
  }
  ```
  - `account_id`: positive integer
  - `torrent_id`: non-negative integer
  - `file_id`: non-negative integer
- **Responses**:
  - `200`:
    ```json
    {
      "success": true,
      "url": "https://cdn.torbox.app/..."
    }
    ```
  - `400`: Validation or TorBox error
  - `401`: `{ "error": "Not authenticated" }`
  - `404`: `{ "error": "Account not found or access denied" }` (or torrent not found/removed on TorBox)
  - `409`: `{ "error": "A CDN link request is already in progress" }`

---

### `GET /api/progress`

Fetches the saved playback resume position for a file.

- **Auth**: Bearer OR `doma-session`
- **Query Params** (all required):
  - `account_id`: integer
  - `torrent_id`: integer
  - `file_id`: integer
- **Example**: `GET /api/progress?account_id=1&torrent_id=54321&file_id=0`
- **Responses**:
  - `200`:
    ```json
    {
      "position": 425.7,
      "duration": 1400,
      "completed": false
    }
    ```
    *(Returns `{ "position": 0, "duration": null, "completed": false }` if no progress is saved yet.)*
  - `400`: Missing/invalid query params
  - `401`: Not authenticated

> **Resume convention used by Relay clients**: resume from `Math.floor(position)` only when `!completed && position > 0 && duration != null && duration > 0 && position < duration - 10`; otherwise start at `"00:00"`.

---

### `POST /api/progress`

Saves playback progress for a file. Automatically marks `completed: true` if `position >= duration - 60` (when `duration > 0`).

- **Auth**: Bearer OR `doma-session` (Aemond authenticates with `Authorization: Bearer <MCP_API_KEY>`)
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0,
    "position": 425.7,
    "duration": 1400,
    "completed": false
  }
  ```
  - `account_id`: positive integer
  - `torrent_id`: non-negative integer
  - `file_id`: non-negative integer
  - `position`: non-negative number (seconds)
  - `duration`: non-negative number or `null` (optional)
  - `completed`: boolean
- **Responses**:
  - `200`: `{ "ok": true }`
  - `400`: Invalid JSON or schema validation failure
  - `401`: `{ "error": "Not authenticated" }`
  - `404`: `{ "error": "Account not found or access denied" }`

---

### `POST /api/next-episode`

Resolves the next episode following a TV file, fetches a TorBox CDN URL for it (even if the next episode lives on another TorBox account owned by the user), and returns its resume `startTime`.

- **Auth**: Bearer OR `doma-session` (Aemond authenticates with `Authorization: Bearer <MCP_API_KEY>`)
- **Lock**: `${userId}:cdn` (shared with `POST /api/cdn-link`)
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0
  }
  ```
- **Responses**:
  - `200` (next episode exists):
    ```json
    {
      "next": {
        "url": "https://cdn.torbox.app/...",
        "account_id": 1,
        "torrent_id": 54321,
        "file_id": 1,
        "startTime": "00:00",
        "season_number": 1,
        "episode_number": 2,
        "filename": "S01E02.mkv",
        "episode_title": "46 Long"
      }
    }
    ```
    *(Note: `startTime` is `"00:00"` or a stringified integer of seconds e.g. `"185"`; `episode_title` is omitted if unavailable.)*
  - `200` (movie, non-TV file, or last episode):
    ```json
    {
      "next": null
    }
    ```
  - `400`: Invalid body or TorBox CDN failure
  - `401`: `{ "error": "Not authenticated" }`
  - `404`: `{ "error": "Account not found or access denied" }`
  - `409`: `{ "error": "A CDN link request is already in progress" }` (clients should retry after ~1.5s)

---

### `GET /api/remote-control`

Server-Sent Events (SSE) stream used by an open Relay browser tab to receive remote play commands (dispatched by the MCP `play_media` tool) and forward them to `http://localhost:9070/play`.

- **Auth**: `doma-session` only
- **Response**: `text/event-stream` emitting `data:<JSON PlayPayload>\n\n` events.

---

## Torrent Search, Cache & Management

### `GET /api/search`

Streams torrent search results across configured indexers over Server-Sent Events (SSE) with a 15-second timeout.

- **Auth**: `doma-session` only
- **Query Params**:
  - `q`: required search query string
  - `sources`: optional comma-separated list of source IDs (omit to search all sources). Valid IDs:
    `fitgirl`, `yts`, `tpb-movies`, `x1337-movies`, `eztv`, `tpb-tv`, `x1337-tv`, `nyaa`, `sukebei`, `subsplease`, `bittorrented`, `bitsearch`, `limetorrents`, `solidtorrents`, `torrentdownloads`, `torrents-csv`.
  - `searchId`: optional string to isolate locks for parallel search tabs
- **SSE Events**:
  - `event: source` — `data: { "sourceId": "...", "results": [...], "error": null | "..." }`
  - `event: done` — `data: { "totalSources": 16 }`

---

### `GET /api/torrent/check-cache`

Checks TorBox instant cache status for a single info hash.

- **Auth**: `doma-session` only
- **Lock**: `${userId}:torrent:check-cache`
- **Query Params**:
  - `hash`: required torrent info hash
  - `account_id`: optional TorBox account ID (defaults to user's first account)
- **Responses**: `200` (TorBox cache payload), `400`, `401`, `409`

---

### `POST /api/torrent/check-cache`

Bulk checks TorBox instant cache status for multiple hashes.

- **Auth**: `doma-session` only
- **Lock**: `${userId}:torrent:check-cache`
- **Request Body**:
  ```json
  {
    "hashes": ["abc123...", "def456..."],
    "account_id": 1
  }
  ```
- **Responses**: `200` (TorBox bulk cache response), `400`, `401`, `409`

---

### `POST /api/torrent/create`

Adds a magnet link to a single TorBox account and optionally inserts already-known `cached_files` directly into Relay's DB without waiting for a full sync.

- **Auth**: `doma-session` only
- **Lock**: `${userId}:torrent:create`
- **Request Body**:
  ```json
  {
    "magnet": "magnet:?xt=urn:btih:...",
    "account_id": 1,
    "add_only_if_cached": true,
    "cached_files": [
      { "id": 0, "name": "Movie/Movie.mkv", "size": 1500000000, "short_name": "Movie.mkv", "mimetype": "video/x-matroska" }
    ],
    "torrent_hash": "abc123...",
    "metadata_hints": {}
  }
  ```
- **Responses**: `200` (`{ ...torboxResult, "files_inserted": number }`), `400`, `401`, `403`, `409`

---

### `POST /api/torrent/create-multiple`

Adds a magnet link across one or more TorBox accounts (`account_ids`). When `cached_files` are supplied and eligible files exist, returns `status: "action_needed"` along with parsed title/year/category hints so the client can confirm TMDB metadata and call `POST /api/torrent/finalize`.

- **Auth**: `doma-session` only
- **Lock**: `${userId}:torrent:create`
- **Request Body**:
  ```json
  {
    "magnet": "magnet:?xt=urn:btih:...",
    "account_ids": [1, 2],
    "add_only_if_cached": true,
    "cached_files": [...],
    "torrent_hash": "abc123...",
    "torrent_name": "Movie.2024.1080p"
  }
  ```
- **Responses**:
  - `200`: `{ "success": true, "status": "action_needed" | "completed" | "partial" | "failed", "results": [...], ... }`
  - `400` / `401` / `403` / `409`

---

### `POST /api/torrent/finalize`

Finalizes newly added torrent files from `/api/torrent/create-multiple` into Relay's local database—either automatically (`auto: true` or no `tmdb_id`) or bound to a specific TMDB entry (`tmdb_id` + `category`).

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "account_results": [{ "account_id": 1, "torrent_id": 54321 }],
    "torrent_hash": "abc123...",
    "torrent_name": "The Sopranos S01",
    "cached_files": [...],
    "auto": false,
    "tmdb_id": 1398,
    "category": "tv"
  }
  ```
- **Responses**:
  - `200`: `{ "success": true, "status": "completed", "total_inserted": 13, "no_eligible_files": false }`
  - `400` / `401` / `403`

---

### `GET /api/torrent/info`

Returns cached torrent metadata (`primary_title`, `primary_media_type`, `torrent_name`, etc.) from Relay's local DB.

- **Auth**: `doma-session` only
- **Query Params**: `account_id` (required), `torrent_id` (required)
- **Responses**: `200`, `400`, `401`, `403`, `404`

---

### `DELETE /api/torrent/delete`

Deletes one or more torrents from TorBox and removes their local database rows.

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321
  }
  ```
  *(Or pass `"torrent_ids": [54321, 54322]` instead of `"torrent_id"`.)*
- **Responses**:
  - `200`: `{ "success": true, "deleted": 1 }` (includes `"partial_errors"` if some failed)
  - `400` / `401` / `403`

---

## Metadata

### `GET /api/metadata`

Searches TMDB directly or looks up cached metadata by filename.

- **Auth**: None
- **Mode 1 — TMDB search**:
  - Query: `?action=search&query=Inception&category=movie` (`category` is `"movie"` or `"tv"`)
  - Response (`200`): `{ "results": [...] }`
- **Mode 2 — Filename lookup**:
  - Query: `?filename=Inception.2010.mkv`
  - Response (`200`): `{ "title": "Inception", "year": "2010", "posterUrl": "https://...", "source": "cache" | "tmdb" }`

---

### `POST /api/metadata`

Overrides TMDB metadata for a file or entire torrent and updates Relay's local database.

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0,
    "tmdb_id": 27205,
    "category": "movie",
    "all_files_in_torrent": false
  }
  ```
- **Responses**:
  - `200`: `{ "success": true, "media": { "tmdbId": 27205, "mediaType": "movie", "title": "...", "year": "...", "posterUrl": "...", "backdropUrl": "...", "overview": "..." } }`
  - `400` / `401` / `403` / `404`

---

## Request Cancellation

### `POST /api/cancel`

Aborts an active in-flight lock for the current user.

- **Auth**: `doma-session` only
- **Request Body**:
  ```json
  {
    "action": "search",
    "searchId": "tab-1"
  }
  ```
  - `action`: one of `"sync"`, `"cdn"`, `"torrent:create"`, `"torrent:check-cache"`, `"search"`
  - `searchId`: optional string (1–128 chars, used when `action === "search"`)
- **Responses**:
  - `200`: `{ "ok": true, "message": "Request cancelled" }`
  - `400` / `401`
  - `404`: `{ "ok": false, "message": "No active request found for this action" }`

---

## Aemond Local Daemon API (`localhost:9070`)

Aemond runs locally on the user's machine (`http://localhost:9070`, CORS `*`) to spawn native desktop media players (`mpv`, `vlc`, `iina`) and manage `mpv` IPC playback tracking + next-episode switching.

### Required Aemond `.env` Variables

| Variable | Purpose |
| --- | --- |
| `MCP_API_KEY` | User's Relay MCP API key (`<userId>:<hmac>`), sent as `Authorization: Bearer <MCP_API_KEY>` to `/api/progress` and `/api/next-episode`. |
| `AEMOND_CRED_KEY` | Optional shared AES-256-GCM secret if decrypting legacy `cipher` payloads. |
| `AEMOND_PORT` / `PORT` | Optional listening port override (defaults to `9070`). |

### `GET /health`

- **Response (`200`)**: `{ "status": "ok" }`

### `POST /play`

Launches a local player with the stream URL.

- **Request Body**:
  ```json
  {
    "player": "mpv",
    "url": "https://cdn.torbox.app/...",
    "startTime": "425",
    "account_id": 1,
    "torrent_id": 54321,
    "file_id": 0,
    "reportUrl": "https://relay.example.com/api/progress"
  }
  ```
  - `player`: required (`"mpv"`, `"vlc"`, `"iina"`, or executable name)
  - `url` (or legacy `cipher`): required stream URL
  - `startTime`: optional seek position string (`"00:00"`, `"MM:SS"`, `"HH:MM:SS"`, or seconds like `"425"`)
  - `account_id`, `torrent_id`, `file_id`, `reportUrl`: optional; when all four are supplied for `player === "mpv"`, Aemond attaches an IPC socket (`--input-ipc-server`), enables the `webdoma_next.lua` `'n'` hotkey (`--script-opts-append=webdoma-enabled=yes` + `webdoma-enable` IPC message), periodically reports progress to `reportUrl`, auto-prefetches `/api/next-episode` in the last 40s, and switches episodes immediately on `'n'` or overlay click.
- **Responses**:
  - `200`: `{ "status": "launched", "player": "mpv" }`
  - `400`: Missing required fields / invalid JSON
  - `401`: Legacy `cipher` decryption failure
  - `404`: Player binary not installed/found
  - `500`: Spawn failure

### `POST /syncplay`

Launches Syncplay using `syncplay.conf` located next to `aemond.ts`.

- **Request Body**:
  ```json
  {
    "player": "mpv",
    "url": "https://cdn.torbox.app/..."
  }
  ```
- **Responses**:
  - `200`: `{ "status": "launched", "player": "mpv", "room": "movie_nights" }`
  - `400` / `401` / `404` / `500`

---

## Common Client Workflows

### 1. Authenticated API Playback + Progress + Next Episode

1. Authenticate with `Authorization: Bearer <MCP_API_KEY>` (or OAuth access token).
2. Discover accounts/media:
   - `GET /api/accounts`
   - `GET /api/library/movies` / `GET /api/library/tv` / `GET /api/library/tv/{showTitle}` / `GET /api/library/continue-watching`
3. Prepare playback for `(account_id, torrent_id, file_id)`:
   - `POST /api/cdn-link` → `{ url }`
   - `GET /api/progress?account_id=...&torrent_id=...&file_id=...` → compute `startTime`
4. Launch player (directly or via Aemond `POST http://localhost:9070/play` with `{ player, url, startTime, account_id, torrent_id, file_id, reportUrl }`).
5. Report progress periodically, on pause, and on end:
   - `POST /api/progress` with `{ account_id, torrent_id, file_id, position, duration, completed }`
6. Fetch next episode (automatically near end or on user skip):
   - `POST /api/next-episode` with `{ account_id, torrent_id, file_id }` → returns `{ next: { url, account_id, torrent_id, file_id, startTime, ... } }` or `{ next: null }`.
   - When switching, report `completed: true` for the old episode and update tracked `(account_id, torrent_id, file_id)` to `next`'s values.

### 2. OAuth 2.0 PKCE Flow for External Apps

1. Fetch `GET /.well-known/oauth-authorization-server`.
2. Register a client via `POST /api/oauth/register` with your local/custom `redirect_uris` to obtain `client_id`.
3. Generate `code_verifier` and `code_challenge = base64url(sha256(code_verifier))`.
4. Open the user's browser to `GET /api/oauth/authorize?response_type=code&client_id=...&redirect_uri=...&code_challenge=...&code_challenge_method=S256&state=...`.
5. Receive `code` on your callback URL and exchange it via `POST /api/oauth/token` (`grant_type=authorization_code`) for `access_token`.
6. Use `Authorization: Bearer <access_token>` on all Bearer-compatible endpoints.
