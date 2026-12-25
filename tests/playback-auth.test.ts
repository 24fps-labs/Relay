import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { getDb, getWatchedPosition } from "../lib/db";
import { encrypt } from "../lib/crypto";
import { deriveMcpApiKey, deriveMcpApiKeyFingerprint } from "../mcp/auth";
import { POST as cdnLinkPost } from "../app/api/cdn-link/route";
import { GET as progressGet, POST as progressPost } from "../app/api/progress/route";
import { POST as nextEpisodePost } from "../app/api/next-episode/route";

describe("Bearer MCP API Key Playback & Next-Episode API Suite", () => {
  const userId1 = 99981;
  const userId2 = 99982;
  const accountId1 = 99981;
  const accountId2 = 99982;
  const otherAccountId = 99983;
  const torrentId = 555001;
  const db = getDb();

  const apiKey1 = `${userId1}:${deriveMcpApiKey(userId1)}`;
  const apiKey2 = `${userId2}:${deriveMcpApiKey(userId2)}`;

  const cleanup = () => {
    if (!db) return;
    db.query("DELETE FROM user_watched WHERE user_id IN (?, ?) OR account_id IN (?, ?, ?)").run(
      userId1,
      userId2,
      accountId1,
      accountId2,
      otherAccountId
    );
    db.query("DELETE FROM remote_list_cache WHERE account_id IN (?, ?, ?)").run(
      accountId1,
      accountId2,
      otherAccountId
    );
    db.query("DELETE FROM user_accounts WHERE user_id IN (?, ?) OR account_id IN (?, ?, ?)").run(
      userId1,
      userId2,
      accountId1,
      accountId2,
      otherAccountId
    );
    db.query("DELETE FROM accounts WHERE id IN (?, ?, ?)").run(
      accountId1,
      accountId2,
      otherAccountId
    );
    db.query("DELETE FROM users WHERE id IN (?, ?)").run(userId1, userId2);
  };

  beforeEach(() => {
    cleanup();
    const futureExp = Math.floor(Date.now() / 1000) + 3600;
    const encryptedPass = encrypt("test-password");
    const encryptedAccess = encrypt("test-torbox-access-token");

    db.query("INSERT INTO users (id, username, password) VALUES (?, ?, ?)").run(
      userId1,
      "test_playback_user1",
      "hash1"
    );
    db.query("INSERT INTO users (id, username, password) VALUES (?, ?, ?)").run(
      userId2,
      "test_playback_user2",
      "hash2"
    );

    db.query(
      "INSERT INTO accounts (id, torbox_email, torbox_password, access_token, token_expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(accountId1, "test_playback_acc1@example.com", encryptedPass, encryptedAccess, futureExp);
    db.query(
      "INSERT INTO accounts (id, torbox_email, torbox_password, access_token, token_expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(accountId2, "test_playback_acc2@example.com", encryptedPass, encryptedAccess, futureExp);
    db.query(
      "INSERT INTO accounts (id, torbox_email, torbox_password, access_token, token_expires_at) VALUES (?, ?, ?, ?, ?)"
    ).run(otherAccountId, "test_playback_acc3@example.com", encryptedPass, encryptedAccess, futureExp);

    db.query("INSERT INTO user_accounts (user_id, account_id) VALUES (?, ?)").run(userId1, accountId1);
    db.query("INSERT INTO user_accounts (user_id, account_id) VALUES (?, ?)").run(userId1, accountId2);
    db.query("INSERT INTO user_accounts (user_id, account_id) VALUES (?, ?)").run(userId2, otherAccountId);

    // Seed TV show across accountId1 (ep 1) and accountId2 (ep 2) to verify cross-account next-episode
    db.query(
      `INSERT INTO remote_list_cache
       (account_id, torrent_id, file_id, remote_path, filename, size, mime_type, raw_title, media_type, show_title, season_number, episode_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      accountId1,
      torrentId,
      1,
      "Test Show/S01E01.mkv",
      "Test.Show.S01E01.mkv",
      200_000_000,
      "video/x-matroska",
      "Test Show",
      "tv",
      "Test Show",
      1,
      1
    );
    db.query(
      `INSERT INTO remote_list_cache
       (account_id, torrent_id, file_id, remote_path, filename, size, mime_type, raw_title, media_type, show_title, season_number, episode_number)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      accountId2,
      torrentId,
      2,
      "Test Show/S01E02.mkv",
      "Test.Show.S01E02.mkv",
      200_000_000,
      "video/x-matroska",
      "Test Show",
      "tv",
      "Test Show",
      1,
      2
    );
  });

  afterAll(cleanup);

  async function withMockedTorboxFetch<T>(fn: () => Promise<T>): Promise<T> {
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
      if (url.startsWith("https://api.torbox.app/v1/api/torrents/requestdl")) {
        const parsed = new URL(url);
        const fileId = parsed.searchParams.get("file_id");
        return new Response(
          JSON.stringify({
            success: true,
            error: null,
            detail: "OK",
            data: `https://cdn.example.test/stream/file-${fileId}.mkv`,
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return originalFetch(input, init);
    }) as typeof fetch;

    try {
      return await fn();
    } finally {
      globalThis.fetch = originalFetch;
    }
  }

  it("POST /api/cdn-link returns url and mcpKeyId without playToken or raw key", async () => {
    await withMockedTorboxFetch(async () => {
      const req = new Request("http://localhost/api/cdn-link", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey1}`,
        },
        body: JSON.stringify({
          account_id: accountId1,
          torrent_id: torrentId,
          file_id: 1,
        }),
      });
      const res = await cdnLinkPost(req);
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body).toEqual({
        success: true,
        url: "https://cdn.example.test/stream/file-1.mkv",
        mcpKeyId: deriveMcpApiKeyFingerprint(apiKey1),
      });
      expect(body.mcpKeyId).toMatch(/^[0-9a-f]{32}$/);
      expect(body.mcpKeyId).not.toContain(apiKey1);
      expect(body.playToken).toBeUndefined();
    });
  });

  it("POST /api/progress requires Bearer auth and enforces account ownership", async () => {
    const unauthReq = new Request("http://localhost/api/progress", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        account_id: accountId1,
        torrent_id: torrentId,
        file_id: 1,
        position: 100,
        duration: 1200,
        completed: false,
      }),
    });
    expect((await progressPost(unauthReq)).status).toBe(401);

    const badTokenReq = new Request("http://localhost/api/progress", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer 1:deadbeef",
      },
      body: JSON.stringify({
        account_id: accountId1,
        torrent_id: torrentId,
        file_id: 1,
        position: 100,
        duration: 1200,
        completed: false,
      }),
    });
    expect((await progressPost(badTokenReq)).status).toBe(401);

    // User 2 cannot post progress to user 1's account
    const wrongOwnerReq = new Request("http://localhost/api/progress", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey2}`,
      },
      body: JSON.stringify({
        account_id: accountId1,
        torrent_id: torrentId,
        file_id: 1,
        position: 100,
        duration: 1200,
        completed: false,
      }),
    });
    expect((await progressPost(wrongOwnerReq)).status).toBe(404);
  });

  it("POST and GET /api/progress save and return seek position with Bearer MCP API key", async () => {
    const postReq = new Request("http://localhost/api/progress", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey1}`,
      },
      body: JSON.stringify({
        account_id: accountId1,
        torrent_id: torrentId,
        file_id: 1,
        position: 425.7,
        duration: 1400,
        completed: false,
      }),
    });
    const postRes = await progressPost(postReq);
    expect(postRes.status).toBe(200);
    expect(await postRes.json()).toEqual({ ok: true });

    const row = getWatchedPosition(userId1, accountId1, torrentId, 1);
    expect(row.position_seconds).toBeCloseTo(425.7, 3);
    expect(row.duration_seconds).toBe(1400);
    expect(row.completed).toBe(0);

    const getReq = new Request(
      `http://localhost/api/progress?account_id=${accountId1}&torrent_id=${torrentId}&file_id=1`,
      {
        headers: { Authorization: `Bearer ${apiKey1}` },
      }
    );
    const getRes = await progressGet(getReq);
    expect(getRes.status).toBe(200);
    expect(await getRes.json()).toEqual({
      position: 425.7,
      duration: 1400,
      completed: false,
    });

    // Position within last 60s automatically marks completed
    const finishReq = new Request("http://localhost/api/progress", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey1}`,
      },
      body: JSON.stringify({
        account_id: accountId1,
        torrent_id: torrentId,
        file_id: 1,
        position: 1365,
        duration: 1400,
        completed: false,
      }),
    });
    expect((await progressPost(finishReq)).status).toBe(200);
    expect(getWatchedPosition(userId1, accountId1, torrentId, 1).completed).toBe(1);
  });

  it("POST /api/next-episode authenticates via Bearer key and returns next file IDs without token", async () => {
    // Save partial watch progress on episode 2 so startTime is populated
    await progressPost(
      new Request("http://localhost/api/progress", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey1}`,
        },
        body: JSON.stringify({
          account_id: accountId2,
          torrent_id: torrentId,
          file_id: 2,
          position: 185,
          duration: 1400,
          completed: false,
        }),
      })
    );

    await withMockedTorboxFetch(async () => {
      // Unauthenticated -> 401
      const unauthRes = await nextEpisodePost(
        new Request("http://localhost/api/next-episode", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ account_id: accountId1, torrent_id: torrentId, file_id: 1 }),
        })
      );
      expect(unauthRes.status).toBe(401);

      // Episode 1 -> Episode 2 (across accounts)
      const res1 = await nextEpisodePost(
        new Request("http://localhost/api/next-episode", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey1}`,
          },
          body: JSON.stringify({ account_id: accountId1, torrent_id: torrentId, file_id: 1 }),
        })
      );
      expect(res1.status).toBe(200);
      const data1 = await res1.json();
      expect(data1.next).toEqual({
        url: "https://cdn.example.test/stream/file-2.mkv",
        account_id: accountId2,
        torrent_id: torrentId,
        file_id: 2,
        startTime: "185",
        season_number: 1,
        episode_number: 2,
        filename: "Test.Show.S01E02.mkv",
      });
      expect(data1.next.token).toBeUndefined();

      // Episode 2 (last episode) -> { next: null }
      const res2 = await nextEpisodePost(
        new Request("http://localhost/api/next-episode", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${apiKey1}`,
          },
          body: JSON.stringify({ account_id: accountId2, torrent_id: torrentId, file_id: 2 }),
        })
      );
      expect(res2.status).toBe(200);
      expect(await res2.json()).toEqual({ next: null });
    });
  });
});
