import { NextResponse } from "next/server";
import { z } from "zod";
import { getAuthenticatedUserId } from "@/lib/api-auth";
import {
  findNextEpisodeForFile,
  getWatchedPosition,
  verifyUserAccountAccess,
} from "@/lib/db";
import { getValidAccessToken, requestCdnLink } from "@/lib/torbox";
import { acquireLock, releaseLock } from "@/lib/in-flight";

export const dynamic = "force-dynamic";

const nextEpisodeSchema = z.object({
  account_id: z.number().int().positive(),
  torrent_id: z.number().int().nonnegative(),
  file_id: z.number().int().nonnegative(),
});

// Called by the Aemond daemon: resolves "what episode comes after the
// given file", mints a CDN link for it, and returns the resume start time.
// Authenticated via Bearer MCP API key (or session cookie). Never logs url.
export async function POST(request: Request) {
  try {
    const userId = await getAuthenticatedUserId(request);
    if (!userId) {
      return NextResponse.json(
        { error: "Not authenticated" },
        { status: 401 }
      );
    }

    let body: unknown;
    try {
      body = await request.json();
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON body" },
        { status: 400 }
      );
    }

    const parsed = nextEpisodeSchema.safeParse(body);
    if (!parsed.success) {
      return NextResponse.json(
        { error: parsed.error.issues[0].message },
        { status: 400 }
      );
    }

    const { account_id, torrent_id, file_id } = parsed.data;
    if (!verifyUserAccountAccess(userId, account_id)) {
      return NextResponse.json(
        { error: "Account not found or access denied" },
        { status: 404 }
      );
    }

    const next = findNextEpisodeForFile(
      userId,
      account_id,
      torrent_id,
      file_id
    );
    if (!next) {
      // Movie, non-TV, or last episode of the show
      return NextResponse.json({ next: null });
    }

    // The next file may live on a different account — verify access to it
    if (!verifyUserAccountAccess(userId, next.account_id)) {
      return NextResponse.json(
        { error: "Account not found or access denied" },
        { status: 404 }
      );
    }

    // SAME lock key as cdn-link — serializes TorBox CDN mints per user.
    // Aemond retries 409 once after ~1.5s.
    const lockKey = `${userId}:cdn`;
    const controller = acquireLock(lockKey);
    if (!controller) {
      return NextResponse.json(
        { error: "A CDN link request is already in progress" },
        { status: 409 }
      );
    }

    try {
      let accessToken: string;
      try {
        accessToken = await getValidAccessToken(next.account_id, controller.signal);
      } catch (e) {
        const message = e instanceof Error && e.message ? e.message : "Failed to authenticate with TorBox";
        return NextResponse.json({ error: message }, { status: 400 });
      }

      let cdnUrl: string;
      try {
        cdnUrl = await requestCdnLink(
          next.torrent_id,
          next.file_id,
          accessToken,
          controller.signal
        );
      } catch (e) {
        const message = e instanceof Error && e.message ? e.message : "Failed to generate CDN link";
        return NextResponse.json({ error: message }, { status: 400 });
      }

      // Resume rule — mirrors lib/client-play.ts:60-70 exactly
      let startTime = "00:00";
      const watched = getWatchedPosition(
        userId,
        next.account_id,
        next.torrent_id,
        next.file_id
      );
      if (watched) {
        const position = Number(watched.position_seconds ?? 0);
        const duration =
          watched.duration_seconds == null ? null : Number(watched.duration_seconds);
        const completed = Boolean(watched.completed);
        if (
          !completed &&
          position > 0 &&
          duration != null &&
          duration > 0 &&
          position < duration - 10
        ) {
          startTime = String(Math.floor(position));
        }
      }

      const episode: Record<string, unknown> = {
        url: cdnUrl,
        account_id: next.account_id,
        torrent_id: next.torrent_id,
        file_id: next.file_id,
        startTime,
        season_number: next.season_number,
        episode_number: next.episode_number,
        filename: next.filename,
      };
      if (next.episode_title) episode.episode_title = next.episode_title;

      return NextResponse.json({ next: episode });
    } finally {
      releaseLock(lockKey, controller);
    }
  } catch (error) {
    console.error("Next episode error:", error);
    return NextResponse.json(
      { error: "Failed to resolve next episode" },
      { status: 500 }
    );
  }
}
