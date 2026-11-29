import { authTables } from "@convex-dev/auth/server";
import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const metadataState = v.union(
  v.literal("pending"),
  v.literal("ready"),
  v.literal("failed"),
  v.literal("unavailable"),
);

export default defineSchema({
  ...authTables,

  /**
   * Nested folders, max 3 levels (depth 0, 1, 2).
   * Rules live in @lvv/core/folders (MAX_FOLDER_DEPTH, canMoveFolder).
   */
  folders: defineTable({
    userId: v.id("users"),
    name: v.string(),
    parentId: v.optional(v.id("folders")), // undefined = top level
    depth: v.number(),
    order: v.number(),
    color: v.optional(v.string()),
    icon: v.optional(v.string()),
  }).index("by_user_parent", ["userId", "parentId"]),

  tags: defineTable({
    userId: v.id("users"),
    name: v.string(),
    nameLower: v.string(),
    color: v.optional(v.string()),
    system: v.optional(v.literal("short")),
  }).index("by_user_name", ["userId", "nameLower"]),

  videos: defineTable({
    userId: v.id("users"),
    youtubeId: v.string(),
    title: v.string(),
    channelId: v.optional(v.string()),
    channelTitle: v.string(),
    description: v.string(),
    durationSec: v.optional(v.number()),
    publishedAt: v.optional(v.number()),
    thumbUrl: v.string(),
    thumbStorageId: v.optional(v.id("_storage")),
    isShort: v.boolean(),
    folderId: v.optional(v.id("folders")), // undefined = Inbox
    notes: v.string(),
    favorite: v.boolean(),
    /** No longer written (docs/adr/0003). Kept so older records still validate. */
    lastOpenedAt: v.optional(v.number()),
    /** When the video was last captured (added, or restored from Trash by capturing it again). Drives Just Added. */
    addedAt: v.optional(v.number()),
    deletedAt: v.optional(v.number()), // soft delete (Trash)
    metadataState,
    metadataError: v.optional(v.string()),
    /** title + channel + tags + notes + description. Rebuilt by lib/search.ts. */
    searchText: v.string(),
  })
    .index("by_user_youtubeId", ["userId", "youtubeId"])
    .index("by_user_folder", ["userId", "folderId"]) // ordered by _creationTime
    .index("by_user_channel", ["userId", "channelId"])
    .index("by_user_favorite", ["userId", "favorite"])
    .index("by_user_deleted", ["userId", "deletedAt"]) // Trash: deletedAt set, newest last
    .index("by_user_addedAt", ["userId", "addedAt"]) // Just Added
    .searchIndex("search", {
      searchField: "searchText",
      filterFields: ["userId", "folderId", "isShort"],
    }),

  /** Join table — Convex can't index into arrays, and "videos with tag X" is a core query. */
  videoTags: defineTable({
    userId: v.id("users"),
    videoId: v.id("videos"),
    tagId: v.id("tags"),
  })
    .index("by_video", ["videoId"])
    .index("by_user_tag", ["userId", "tagId"]),

  /**
   * Per-device tokens the iOS Share Extension uses to call /share (docs/adr/0001).
   * Only a SHA-256 hash is stored; the app holds the token in a shared Keychain item.
   */
  shareTokens: defineTable({
    userId: v.id("users"),
    tokenHash: v.string(),
    lastUsedAt: v.optional(v.number()),
  })
    .index("by_hash", ["tokenHash"])
    .index("by_user", ["userId"]),

  /**
   * Watch Progress, one record per video (docs/adr/0003). Kept apart from
   * videos so a save never reloads the library lists that subscribe to them.
   * Devices read it with one-shot "changed since" requests, not subscriptions.
   */
  watchProgress: defineTable({
    userId: v.id("users"),
    videoId: v.id("videos"),
    seconds: v.number(),
    durationSec: v.optional(v.number()),
    /** When the device saved it (ms). The later one wins. */
    savedAt: v.number(),
    /** When the server last changed it (ms). The "changed since" cursor. */
    updatedAt: v.number(),
  })
    .index("by_video", ["videoId"])
    .index("by_user_updated", ["userId", "updatedAt"]),

  /**
   * A Folder File import (docs/folder-files-plan.md): which folders it created
   * or merged into (by the file's folder keys), for Undo Import and the summary.
   */
  imports: defineTable({
    userId: v.id("users"),
    state: v.union(v.literal("running"), v.literal("done"), v.literal("undoing"), v.literal("undone")),
    /** Where the top folder went; undefined = top level. */
    destinationId: v.optional(v.id("folders")),
    rootFolderId: v.id("folders"),
    /** Each folder in the file (by key) and the library folder it landed in. */
    folders: v.array(v.object({ key: v.string(), folderId: v.id("folders") })),
    /** Folders this import created (not ones it merged into). Undo deletes these. */
    createdFolderIds: v.array(v.id("folders")),
    timestampsAdded: v.number(),
    /** New videos so far, to stagger their metadata fetches. */
    addedCount: v.number(),
  }).index("by_user", ["userId"]),

  /** One per video an import touched. */
  importItems: defineTable({
    userId: v.id("users"),
    importId: v.id("imports"),
    videoId: v.id("videos"),
    kind: v.union(v.literal("added"), v.literal("restored"), v.literal("existing")),
    /** A restored video's folder while it was in Trash, so Undo can put it back. */
    previousFolderId: v.optional(v.id("folders")),
  })
    .index("by_import_video", ["importId", "videoId"])
    .index("by_user", ["userId"]),

  bookmarks: defineTable({
    userId: v.id("users"),
    videoId: v.id("videos"),
    seconds: v.number(),
    label: v.string(),
    note: v.optional(v.string()),
    source: v.union(v.literal("user"), v.literal("chapter")),
  })
    .index("by_video_time", ["videoId", "seconds"])
    .searchIndex("search", { searchField: "label", filterFields: ["userId"] }),
});
