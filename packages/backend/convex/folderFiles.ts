/**
 * Folder Files: Export and Import (docs/folder-files-plan.md, docs/adr/0004).
 *
 * Export runs as an action reading the library in batches, so a 1,000-video
 * folder never hits a single query's read limits. Import is driven by the app
 * in steps: startImport (folders), importVideos (50 videos per call),
 * finishImport. Each step re-validates what it's sent; the file is untrusted.
 */
import {
  buildFolderFile,
  canImportUnder,
  checkFolderFileVideo,
  checkImportSkeleton,
  folderMatchKey,
  IMPORT_BATCH_SIZE,
  isValidVideoId,
  MAX_FOLDER_FILE_VIDEOS,
  notesAfterImport,
  thumbnailUrl,
  timestampsToAdd,
  uniqueFolderName,
  buildSearchText,
  checkFolderName,
  type BuildResult,
  type ExportSourceFolder,
  type ExportSourceVideo,
  type FolderFileVideo,
  type ImportFolderSkeleton,
} from "@lvv/core";
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import {
  action,
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { requireOwnedFolder, requireUserId } from "./lib/auth";
import { rebuildSearchText } from "./lib/search";
import { attachTag, ensureShortTag, tagsForVideo } from "./lib/tags";

const includesValidator = v.object({ notes: v.boolean(), timestamps: v.boolean(), tags: v.boolean() });

/** Videos per internal export read. */
const EXPORT_BATCH = 100;
/** Gap between imported videos' metadata fetches, so a big import doesn't burst the YouTube API. */
const METADATA_STAGGER_MS = 200;
/** Import items Undo handles per mutation. */
const UNDO_BATCH = 100;

// ─── Export ──────────────────────────────────────────────────────────────────

type FolderShape = { name: string; color?: string; icon?: string; videoIds: Id<"videos">[]; folders: FolderShape[] };

async function liveVideoIds(ctx: QueryCtx, userId: Id<"users">, folderId: Id<"folders">, limit: number) {
  const videos = await ctx.db
    .query("videos")
    .withIndex("by_user_folder", (q) => q.eq("userId", userId).eq("folderId", folderId))
    .filter((q) => q.eq(q.field("deletedAt"), undefined))
    .take(limit);
  return videos.map((v) => v._id);
}

/** A folder's tree with its live video IDs. Null if it's over the video limit. */
export const folderShape = internalQuery({
  args: { userId: v.id("users"), folderId: v.id("folders") },
  handler: async (ctx, { userId, folderId }): Promise<{ shape: FolderShape; count: number } | null> => {
    const all = await ctx.db
      .query("folders")
      .withIndex("by_user_parent", (q) => q.eq("userId", userId))
      .take(1000);
    const root = all.find((f) => f._id === folderId);
    if (!root) throw new ConvexError("Folder not found");
    let count = 0;
    const build = async (f: Doc<"folders">): Promise<FolderShape | null> => {
      const videoIds = await liveVideoIds(ctx, userId, f._id, MAX_FOLDER_FILE_VIDEOS + 1 - count);
      count += videoIds.length;
      if (count > MAX_FOLDER_FILE_VIDEOS) return null;
      const children = all
        .filter((c) => c.parentId === f._id)
        .sort((a, b) => a.order - b.order || a.name.localeCompare(b.name));
      const folders: FolderShape[] = [];
      for (const c of children) {
        const shape = await build(c);
        if (!shape) return null;
        folders.push(shape);
      }
      return { name: f.name, color: f.color, icon: f.icon, videoIds, folders };
    };
    const shape = await build(root);
    return shape ? { shape, count } : null;
  },
});

/** Everything a file needs about some videos. Skips ones that are gone, trashed, or not the user's. */
export const exportVideoDetails = internalQuery({
  args: { userId: v.id("users"), videoIds: v.array(v.id("videos")) },
  handler: async (ctx, { userId, videoIds }): Promise<(ExportSourceVideo & { _id: Id<"videos"> })[]> => {
    const out: (ExportSourceVideo & { _id: Id<"videos"> })[] = [];
    for (const id of videoIds) {
      const video = await ctx.db.get(id);
      if (!video || video.userId !== userId || video.deletedAt !== undefined) continue;
      const [tags, bookmarks] = await Promise.all([
        tagsForVideo(ctx, id),
        ctx.db
          .query("bookmarks")
          .withIndex("by_video_time", (q) => q.eq("videoId", id))
          .filter((q) => q.eq(q.field("source"), "user"))
          .collect(),
      ]);
      out.push({
        _id: id,
        youtubeId: video.youtubeId,
        title: video.title,
        channelTitle: video.channelTitle,
        durationSec: video.durationSec,
        isShort: video.isShort,
        notes: video.notes,
        timestamps: bookmarks.map((b) => ({ seconds: b.seconds, label: b.label })),
        tags: tags.map((t) => t.name),
      });
    }
    return out;
  },
});

export const viewer = internalQuery({
  args: {},
  handler: async (ctx) => await requireUserId(ctx),
});

/** Build a Folder File from a folder and all its subfolders. */
export const exportFolder = action({
  args: { folderId: v.id("folders"), includes: includesValidator },
  handler: async (ctx, { folderId, includes }): Promise<BuildResult> => {
    const userId = await ctx.runQuery(internal.folderFiles.viewer, {});
    const result = await ctx.runQuery(internal.folderFiles.folderShape, { userId, folderId });
    if (!result) {
      return {
        ok: false,
        reason: `A folder file can hold at most ${MAX_FOLDER_FILE_VIDEOS.toLocaleString("en-US")} videos, and this folder has more.`,
      };
    }
    const ids: Id<"videos">[] = [];
    const collect = (s: FolderShape) => {
      ids.push(...s.videoIds);
      s.folders.forEach(collect);
    };
    collect(result.shape);

    const details = new Map<string, ExportSourceVideo & { _id: Id<"videos"> }>();
    for (let i = 0; i < ids.length; i += EXPORT_BATCH) {
      const batch = await ctx.runQuery(internal.folderFiles.exportVideoDetails, { userId, videoIds: ids.slice(i, i + EXPORT_BATCH) });
      for (const d of batch) details.set(d._id, d);
    }
    const toSource = (s: FolderShape): ExportSourceFolder => ({
      name: s.name,
      color: s.color,
      icon: s.icon,
      videos: s.videoIds.flatMap((id) => {
        const d = details.get(id);
        return d ? [stripId(d)] : [];
      }),
      folders: s.folders.map(toSource),
    });
    return buildFolderFile(toSource(result.shape), includes);
  },
});

/** Build a Folder File from a selection of videos, as one folder named `name`. */
export const exportVideos = action({
  args: { videoIds: v.array(v.id("videos")), name: v.string(), includes: includesValidator },
  handler: async (ctx, { videoIds, name, includes }): Promise<BuildResult> => {
    const check = checkFolderName(name);
    if (!check.ok) return { ok: false, reason: check.reason };
    if (videoIds.length > MAX_FOLDER_FILE_VIDEOS) {
      return { ok: false, reason: `A folder file can hold at most ${MAX_FOLDER_FILE_VIDEOS.toLocaleString("en-US")} videos.` };
    }
    const userId = await ctx.runQuery(internal.folderFiles.viewer, {});
    const videos: ExportSourceVideo[] = [];
    const unique = [...new Set(videoIds)];
    for (let i = 0; i < unique.length; i += EXPORT_BATCH) {
      const batch = await ctx.runQuery(internal.folderFiles.exportVideoDetails, { userId, videoIds: unique.slice(i, i + EXPORT_BATCH) });
      videos.push(...batch.map(stripId));
    }
    if (videos.length === 0) return { ok: false, reason: "None of those videos can be exported." };
    return buildFolderFile({ name: check.name, videos, folders: [] }, includes);
  },
});

function stripId({ _id, ...rest }: ExportSourceVideo & { _id: Id<"videos"> }): ExportSourceVideo {
  void _id;
  return rest;
}

// ─── Import preview ──────────────────────────────────────────────────────────

/** How many of a file's videos the user already has, live or in Trash. */
export const previewImport = query({
  args: { youtubeIds: v.array(v.string()) },
  handler: async (ctx, { youtubeIds }) => {
    const userId = await requireUserId(ctx);
    if (youtubeIds.length > MAX_FOLDER_FILE_VIDEOS) throw new ConvexError("Too many videos.");
    let inLibrary = 0;
    let inTrash = 0;
    for (const youtubeId of new Set(youtubeIds)) {
      if (!isValidVideoId(youtubeId)) continue;
      const existing = await ctx.db
        .query("videos")
        .withIndex("by_user_youtubeId", (q) => q.eq("userId", userId).eq("youtubeId", youtubeId))
        .unique();
      if (!existing) continue;
      if (existing.deletedAt === undefined) inLibrary++;
      else inTrash++;
    }
    return { inLibrary, inTrash };
  },
});

// ─── Import ──────────────────────────────────────────────────────────────────

async function childFolders(ctx: QueryCtx, userId: Id<"users">, parentId: Id<"folders"> | undefined) {
  return await ctx.db
    .query("folders")
    .withIndex("by_user_parent", (q) => q.eq("userId", userId).eq("parentId", parentId))
    .take(1000);
}

async function requireOwnedImport(ctx: QueryCtx, importId: Id<"imports">) {
  const userId = await requireUserId(ctx);
  const record = await ctx.db.get(importId);
  if (!record || record.userId !== userId) throw new ConvexError("Import not found");
  return { userId, record };
}

/**
 * Create the file's folder tree under `destinationId` (undefined = top level).
 * "merge" reuses a same-name folder at each level; "new" gives the top folder
 * a free name ("Name (2)") when it clashes.
 */
export const startImport = mutation({
  args: {
    destinationId: v.optional(v.id("folders")),
    mode: v.union(v.literal("merge"), v.literal("new")),
    skeleton: v.any(),
  },
  handler: async (ctx, { destinationId, mode, skeleton: raw }) => {
    const userId = await requireUserId(ctx);
    const check = checkImportSkeleton(raw);
    if (!check.ok) throw new ConvexError(check.reason);
    const destination = destinationId ? (await requireOwnedFolder(ctx, destinationId)).folder : undefined;
    if (!canImportUnder(destination?.depth, check.height)) {
      throw new ConvexError("This folder file doesn't fit there: folders can only be nested 3 levels deep.");
    }

    const folders: { key: string; folderId: Id<"folders"> }[] = [];
    const created: Id<"folders">[] = [];

    const place = async (node: ImportFolderSkeleton, parentId: Id<"folders"> | undefined, depth: number, merge: boolean) => {
      const siblings = await childFolders(ctx, userId, parentId);
      const match = merge ? siblings.find((s) => folderMatchKey(s.name) === folderMatchKey(node.name)) : undefined;
      let folderId: Id<"folders">;
      if (match) {
        folderId = match._id;
      } else {
        const order = siblings.reduce((max, f) => Math.max(max, f.order), -1) + 1;
        folderId = await ctx.db.insert("folders", {
          userId,
          name: uniqueFolderName(node.name, siblings.map((s) => s.name)),
          parentId,
          depth,
          order,
          color: node.color,
          icon: node.icon,
        });
        created.push(folderId);
      }
      folders.push({ key: node.key, folderId });
      // Below a folder this import created there's nothing to merge with.
      for (const child of node.folders) await place(child, folderId, depth + 1, !!match);
    };
    await place(check.skeleton, destination?._id, destination ? destination.depth + 1 : 0, mode === "merge");

    const importId = await ctx.db.insert("imports", {
      userId,
      state: "running",
      destinationId: destination?._id,
      rootFolderId: folders[0]!.folderId,
      folders,
      createdFolderIds: created,
      timestampsAdded: 0,
      addedCount: 0,
    });
    return { importId, rootFolderId: folders[0]!.folderId };
  },
});

async function findOrCreateTag(ctx: MutationCtx, userId: Id<"users">, name: string): Promise<Id<"tags">> {
  const existing = await ctx.db
    .query("tags")
    .withIndex("by_user_name", (q) => q.eq("userId", userId).eq("nameLower", name.toLowerCase()))
    .unique();
  return existing?._id ?? (await ctx.db.insert("tags", { userId, name, nameLower: name.toLowerCase() }));
}

/** Add incoming Timestamps, notes (only if the video has none), and tags to a video already in the library. */
async function addExtras(ctx: MutationCtx, userId: Id<"users">, video: Doc<"videos">, incoming: FolderFileVideo) {
  const bookmarks = await ctx.db
    .query("bookmarks")
    .withIndex("by_video_time", (q) => q.eq("videoId", video._id))
    .filter((q) => q.eq(q.field("source"), "user"))
    .collect();
  const toAdd = timestampsToAdd(
    bookmarks.map((b) => b.seconds),
    incoming.timestamps,
  );
  for (const t of toAdd) {
    await ctx.db.insert("bookmarks", { userId, videoId: video._id, seconds: t.seconds, label: t.label, source: "user" });
  }
  const notes = notesAfterImport(video.notes, incoming.notes);
  if (notes !== undefined) await ctx.db.patch(video._id, { notes });
  for (const name of incoming.tags ?? []) await attachTag(ctx, userId, video._id, await findOrCreateTag(ctx, userId, name));
  return toAdd.length;
}

/** Add one batch of the file's videos (at most IMPORT_BATCH_SIZE). */
export const importVideos = mutation({
  args: {
    importId: v.id("imports"),
    items: v.array(v.object({ folderKey: v.string(), video: v.any() })),
  },
  handler: async (ctx, { importId, items }) => {
    const { userId, record } = await requireOwnedImport(ctx, importId);
    if (record.state !== "running") throw new ConvexError("This import has already finished.");
    if (items.length > IMPORT_BATCH_SIZE) throw new ConvexError("Too many videos in one batch.");
    const folderFor = new Map(record.folders.map((f) => [f.key, f.folderId]));

    let timestampsAdded = 0;
    let addedCount = record.addedCount;
    for (const item of items) {
      const folderId = folderFor.get(item.folderKey);
      if (!folderId) throw new ConvexError("The folder list isn't valid.");
      const check = checkFolderFileVideo(item.video);
      if (!check.ok) throw new ConvexError(check.reason);
      const incoming = check.video;

      const existing = await ctx.db
        .query("videos")
        .withIndex("by_user_youtubeId", (q) => q.eq("userId", userId).eq("youtubeId", incoming.youtubeId))
        .unique();

      if (existing) {
        // The same video twice in one import (a broken file): count it once.
        const seen = await ctx.db
          .query("importItems")
          .withIndex("by_import_video", (q) => q.eq("importId", importId).eq("videoId", existing._id))
          .first();
        if (seen) continue;
        const trashed = existing.deletedAt !== undefined;
        if (trashed) await ctx.db.patch(existing._id, { deletedAt: undefined, folderId });
        timestampsAdded += await addExtras(ctx, userId, existing, incoming);
        await rebuildSearchText(ctx, existing._id);
        await ctx.db.insert("importItems", {
          userId,
          importId,
          videoId: existing._id,
          kind: trashed ? "restored" : "existing",
          previousFolderId: trashed ? existing.folderId : undefined,
        });
        continue;
      }

      const base = { title: incoming.title, channelTitle: incoming.channelTitle, description: "", notes: incoming.notes ?? "" };
      // No addedAt: imported videos aren't in Just Added.
      const videoId = await ctx.db.insert("videos", {
        userId,
        youtubeId: incoming.youtubeId,
        ...base,
        durationSec: incoming.durationSec,
        thumbUrl: thumbnailUrl(incoming.youtubeId),
        isShort: incoming.isShort,
        folderId,
        favorite: false,
        metadataState: "pending",
        searchText: buildSearchText({ ...base, tagNames: [] }),
      });
      for (const t of timestampsToAdd([], incoming.timestamps)) {
        await ctx.db.insert("bookmarks", { userId, videoId, seconds: t.seconds, label: t.label, source: "user" });
        timestampsAdded++;
      }
      for (const name of incoming.tags ?? []) await attachTag(ctx, userId, videoId, await findOrCreateTag(ctx, userId, name));
      if (incoming.isShort) await attachTag(ctx, userId, videoId, await ensureShortTag(ctx, userId));
      await rebuildSearchText(ctx, videoId);
      await ctx.db.insert("importItems", { userId, importId, videoId, kind: "added" });
      await ctx.scheduler.runAfter(addedCount * METADATA_STAGGER_MS, internal.youtube.fetchMetadata, {
        videoId,
        youtubeId: incoming.youtubeId,
        knownShort: incoming.isShort,
      });
      addedCount++;
    }
    await ctx.db.patch(importId, { timestampsAdded: record.timestampsAdded + timestampsAdded, addedCount });
  },
});

export const finishImport = mutation({
  args: { importId: v.id("imports") },
  handler: async (ctx, { importId }) => {
    const { record } = await requireOwnedImport(ctx, importId);
    if (record.state === "running") await ctx.db.patch(importId, { state: "done" });
  },
});

/** The import summary. Live, so the unavailable count fills in as metadata arrives. */
export const importSummary = query({
  args: { importId: v.id("imports") },
  handler: async (ctx, { importId }) => {
    const { record } = await requireOwnedImport(ctx, importId);
    const items = await ctx.db
      .query("importItems")
      .withIndex("by_import_video", (q) => q.eq("importId", importId))
      .take(MAX_FOLDER_FILE_VIDEOS + 1);
    const counts = { added: 0, existing: 0, restored: 0, unavailable: 0 };
    const existing: { videoId: Id<"videos">; title: string; folderId: Id<"folders"> | null }[] = [];
    for (const item of items) {
      counts[item.kind]++;
      const video = await ctx.db.get(item.videoId);
      if (!video) continue;
      if (item.kind === "added" && video.metadataState === "unavailable") counts.unavailable++;
      if (item.kind === "existing") existing.push({ videoId: video._id, title: video.title || video.youtubeId, folderId: video.folderId ?? null });
    }
    return {
      state: record.state,
      rootFolderId: record.rootFolderId,
      timestampsAdded: record.timestampsAdded,
      counts,
      existing,
    };
  },
});

/**
 * Undo Import: delete the folders it created, Trash the videos it added, and
 * send videos it restored back to Trash in their old folders. Notes,
 * Timestamps, and tags it added to videos the user already had stay.
 */
export const undoImport = mutation({
  args: { importId: v.id("imports") },
  handler: async (ctx, { importId }) => {
    const { record } = await requireOwnedImport(ctx, importId);
    if (record.state === "undoing" || record.state === "undone") return;
    await ctx.db.patch(importId, { state: "undoing" });
    await ctx.scheduler.runAfter(0, internal.folderFiles.continueUndo, { importId });
  },
});

export const continueUndo = internalMutation({
  args: { importId: v.id("imports") },
  handler: async (ctx, { importId }) => {
    const record = await ctx.db.get(importId);
    if (!record || record.state !== "undoing") return;
    const now = Date.now();
    const items = await ctx.db
      .query("importItems")
      .withIndex("by_import_video", (q) => q.eq("importId", importId))
      .take(UNDO_BATCH);
    for (const item of items) {
      const video = await ctx.db.get(item.videoId);
      if (video && video.deletedAt === undefined) {
        if (item.kind === "added") await ctx.db.patch(video._id, { deletedAt: now });
        if (item.kind === "restored") {
          const previous = item.previousFolderId ? await ctx.db.get(item.previousFolderId) : null;
          await ctx.db.patch(video._id, { deletedAt: now, folderId: previous?._id });
        }
      }
      await ctx.db.delete(item._id);
    }
    if (items.length === UNDO_BATCH) {
      await ctx.scheduler.runAfter(0, internal.folderFiles.continueUndo, { importId });
      return;
    }

    // Anything still in a folder the import created (including the videos it
    // just Trashed) moves to where the import went, then the folders go.
    for (const folderId of record.createdFolderIds) {
      const folder = await ctx.db.get(folderId);
      if (!folder) continue;
      const videos = await ctx.db
        .query("videos")
        .withIndex("by_user_folder", (q) => q.eq("userId", record.userId).eq("folderId", folderId))
        .collect();
      for (const video of videos) await ctx.db.patch(video._id, { folderId: record.destinationId });
    }
    for (const folderId of record.createdFolderIds) {
      if (await ctx.db.get(folderId)) await ctx.db.delete(folderId);
    }
    await ctx.db.patch(importId, { state: "undone" });
  },
});
