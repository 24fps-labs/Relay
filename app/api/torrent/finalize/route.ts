import { NextResponse } from "next/server";
import { getSession } from "@/lib/session";
import {
  verifyUserAccountAccess,
  updateAccountUpdatedTime,
  upsertMedia,
  upsertTorrent,
  upsertRemoteFile,
  upsertTvEpisode,
} from "@/lib/db";
import { fetchTmdbMediaDetails, fetchSeasonEpisodes } from "@/lib/tmdb";
import { processAndInsertFile, isFileEligible } from "@/lib/sync";
import { parseMediaFilename } from "@/lib/parser";

export const dynamic = "force-dynamic";

interface AccountResultRef {
  account_id: number;
  torrent_id: number;
}

interface CachedFilePayload {
  id: number;
  name: string;
  size?: number;
  short_name?: string;
  mimetype?: string;
}

export async function POST(request: Request) {
  try {
    const session = await getSession();
    if (!session.userId) {
      return NextResponse.json({ error: "Not authenticated" }, { status: 401 });
    }

    const body = await request.json();
    const {
      account_results,
      torrent_hash,
      torrent_name,
      cached_files,
      auto,
      tmdb_id,
      category,
    } = body;

    if (!Array.isArray(account_results) || account_results.length === 0) {
      return NextResponse.json({ error: "Missing account_results" }, { status: 400 });
    }

    // Verify user owns all accounts
    for (const acc of account_results as AccountResultRef[]) {
      if (!verifyUserAccountAccess(session.userId, acc.account_id)) {
        return NextResponse.json(
          { error: `Access denied for account ${acc.account_id}` },
          { status: 403 }
        );
      }
    }

    const files: CachedFilePayload[] = Array.isArray(cached_files) ? cached_files : [];

    // Path A: Auto resolution (user skipped or dismissed dialog)
    if (auto || !tmdb_id) {
      let totalInserted = 0;
      for (const acc of account_results as AccountResultRef[]) {
        for (const file of files) {
          if (!file || typeof file.id !== "number" || !file.name) continue;
          try {
            const inserted = await processAndInsertFile(
              acc.account_id,
              acc.torrent_id,
              torrent_hash || null,
              {
                id: file.id,
                name: file.name,
                short_name: file.short_name,
                size: file.size || 0,
                mimetype: file.mimetype,
              },
              undefined,
              torrent_name || null
            );
            if (inserted) totalInserted++;
          } catch (e) {
            console.error("Auto finalize file error:", e);
          }
        }
        updateAccountUpdatedTime(acc.account_id);
      }

      return NextResponse.json({
        success: true,
        status: "completed",
        total_inserted: totalInserted,
        ...(totalInserted === 0 ? { no_eligible_files: true } : {}),
      });
    }

    // Path B: User selected exact TMDB entry
    const eligibleEntries = files
      .filter((file): file is CachedFilePayload => Boolean(file && typeof file.id === "number" && file.name))
      .map((file) => {
        const remotePath = file.name;
        const filename = file.short_name || remotePath.split("/").pop() || remotePath;
        return { file, remotePath, filename };
      })
      .filter(({ filename, file }) =>
        isFileEligible(filename, file.size || 0, {
          remotePath: file.name,
          torrentName: torrent_name || null,
        })
      );

    if (eligibleEntries.length === 0) {
      return NextResponse.json({
        success: true,
        status: "completed",
        total_inserted: 0,
        no_eligible_files: true,
      });
    }

    const mediaType: "movie" | "tv" = category === "tv" ? "tv" : "movie";
    const tmdbIdNum = Number(tmdb_id);

    // 1. Fetch TMDB details and upsert into media table
    const details = await fetchTmdbMediaDetails(tmdbIdNum, mediaType);
    if (details) {
      const posterUrl = details.posterPath
        ? `https://image.tmdb.org/t/p/w500${details.posterPath}`
        : "";
      const backdropUrl = details.backdropPath
        ? `https://image.tmdb.org/t/p/w1280${details.backdropPath}`
        : "";

      upsertMedia(
        tmdbIdNum,
        details.title,
        details.year,
        posterUrl,
        mediaType,
        backdropUrl,
        details.overview
      );
    }

    const parsedEntries = eligibleEntries.map(({ file, remotePath, filename }) => ({
      file,
      remotePath,
      filename,
      parsed: parseMediaFilename(filename, { remotePath, torrentName: torrent_name || null }),
    }));

    // 2. If TV series, fetch episode metadata for every detected season (defaulting to season 1)
    if (mediaType === "tv") {
      const detectedSeasons = new Set<number>();
      for (const entry of parsedEntries) {
        if (entry.parsed.season !== undefined && entry.parsed.season > 0) {
          detectedSeasons.add(entry.parsed.season);
        }
      }
      if (detectedSeasons.size === 0) detectedSeasons.add(1);

      for (const seasonNum of detectedSeasons) {
        try {
          const episodes = await fetchSeasonEpisodes(tmdbIdNum, seasonNum);
          if (Array.isArray(episodes)) {
            for (const ep of episodes) {
              upsertTvEpisode(
                tmdbIdNum,
                seasonNum,
                ep.episodeNumber,
                ep.episodeTitle,
                ep.overview,
                ep.stillUrl
              );
            }
          }
        } catch (e) {
          console.error(`Failed to fetch season ${seasonNum} episodes on finalize:`, e);
        }
      }
    }

    // 3. Insert all eligible files for each account
    let totalInserted = 0;
    const primaryTitle = details?.title || torrent_name || "Media";

    for (const acc of account_results as AccountResultRef[]) {
      for (const { file, remotePath, filename, parsed } of parsedEntries) {
        const epStart = parsed.episodes && parsed.episodes.length > 0 ? parsed.episodes[0] : null;
        const epEnd =
          parsed.episodes && parsed.episodes.length > 1
            ? parsed.episodes[parsed.episodes.length - 1]
            : null;

        upsertTorrent(
          acc.account_id,
          acc.torrent_id,
          torrent_name || primaryTitle,
          torrent_hash || null,
          mediaType,
          primaryTitle,
          tmdbIdNum
        );

        upsertRemoteFile(
          acc.account_id,
          acc.torrent_id,
          file.id,
          remotePath,
          filename,
          file.short_name || null,
          file.size || 0,
          file.mimetype || "application/octet-stream",
          torrent_hash || null,
          tmdbIdNum,
          primaryTitle,
          parsed.year || details?.year || null,
          mediaType,
          mediaType === "tv" ? primaryTitle : null,
          parsed.season ?? null,
          epStart,
          epEnd,
          parsed.year || details?.year || null
        );

        totalInserted++;
      }

      updateAccountUpdatedTime(acc.account_id);
    }

    return NextResponse.json({
      success: true,
      status: "completed",
      total_inserted: totalInserted,
    });
  } catch (error) {
    console.error("Finalize torrent error:", error);
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "Failed to finalize torrent" },
      { status: 500 }
    );
  }
}
