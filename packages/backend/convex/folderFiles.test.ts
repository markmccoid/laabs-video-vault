import { IMPORT_BATCH_SIZE, chunk, folderFileYoutubeIds, parseFolderFile, planImport, serializeFolderFile, type FolderFile } from "@lvv/core";
import { convexTest } from "convex-test";
import { describe, expect, it } from "vitest";
import { api } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import schema from "./schema";
import { modules } from "./test.setup";

const ID_A = "aaaaaaaaaaa";
const ID_B = "bbbbbbbbbbb";
const ID_C = "ccccccccccc";

async function setup() {
  const t = convexTest(schema, modules);
  const senderId = await t.run((ctx) => ctx.db.insert("users", { email: "a@example.com" }));
  const recipientId = await t.run((ctx) => ctx.db.insert("users", { email: "b@example.com" }));
  const sender = t.withIdentity({ subject: `${senderId}|session` });
  const recipient = t.withIdentity({ subject: `${recipientId}|session` });
  return { t, sender, recipient, senderId, recipientId };
}

type T = Awaited<ReturnType<typeof setup>>["t"];

async function insertVideo(
  t: T,
  userId: Id<"users">,
  youtubeId: string,
  opts: { folderId?: Id<"folders">; notes?: string; deletedAt?: number; timestamps?: number[]; tags?: string[] } = {},
) {
  return await t.run(async (ctx) => {
    const videoId = await ctx.db.insert("videos", {
      userId,
      youtubeId,
      title: `Title ${youtubeId}`,
      channelTitle: "Channel",
      description: "",
      thumbUrl: "",
      isShort: false,
      folderId: opts.folderId,
      notes: opts.notes ?? "",
      favorite: true,
      deletedAt: opts.deletedAt,
      metadataState: "ready",
      searchText: "",
    });
    for (const seconds of opts.timestamps ?? []) {
      await ctx.db.insert("bookmarks", { userId, videoId, seconds, label: `at ${seconds}`, source: "user" });
    }
    await ctx.db.insert("bookmarks", { userId, videoId, seconds: 1, label: "Chapter", source: "chapter" });
    for (const name of opts.tags ?? []) {
      const tagId = await ctx.db.insert("tags", { userId, name, nameLower: name });
      await ctx.db.insert("videoTags", { userId, videoId, tagId });
    }
    return videoId;
  });
}

/** Sender's "Woodworking" › "Jigs" with three videos. */
async function senderLibrary(t: T, sender: Awaited<ReturnType<typeof setup>>["sender"], senderId: Id<"users">) {
  const wood = await sender.mutation(api.folders.create, { name: "Woodworking" });
  const jigs = await sender.mutation(api.folders.create, { name: "Jigs", parentId: wood });
  await insertVideo(t, senderId, ID_A, { folderId: wood, notes: "Great intro", timestamps: [42], tags: ["tools"] });
  await insertVideo(t, senderId, ID_B, { folderId: jigs, timestamps: [10, 20] });
  await insertVideo(t, senderId, ID_C, { folderId: jigs, deletedAt: 1 }); // trashed: never exported
  return { wood, jigs };
}

async function exportFile(sender: Awaited<ReturnType<typeof setup>>["sender"], folderId: Id<"folders">, tags = false) {
  const result = await sender.action(api.folderFiles.exportFolder, { folderId, includes: { notes: true, timestamps: true, tags } });
  if (!result.ok) throw new Error(result.reason);
  // Through text, as the apps do.
  const parsed = parseFolderFile(serializeFolderFile(result.file));
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.file;
}

type Recipient = Awaited<ReturnType<typeof setup>>["recipient"];

async function runImport(
  recipient: Recipient,
  file: FolderFile,
  opts: { destinationId?: Id<"folders">; mode?: "merge" | "new"; tags?: boolean } = {},
) {
  const plan = planImport(file, { tags: opts.tags ?? true });
  const { importId, rootFolderId } = await recipient.mutation(api.folderFiles.startImport, {
    destinationId: opts.destinationId,
    mode: opts.mode ?? "merge",
    skeleton: plan.skeleton,
  });
  for (const items of chunk(plan.videos, IMPORT_BATCH_SIZE)) {
    await recipient.mutation(api.folderFiles.importVideos, { importId, items });
  }
  await recipient.mutation(api.folderFiles.finishImport, { importId });
  return { importId, rootFolderId };
}

async function videoByYoutubeId(t: T, userId: Id<"users">, youtubeId: string) {
  return await t.run((ctx) =>
    ctx.db
      .query("videos")
      .withIndex("by_user_youtubeId", (q) => q.eq("userId", userId).eq("youtubeId", youtubeId))
      .unique(),
  );
}

describe("folderFiles export", () => {
  it("exports a folder tree with notes and user timestamps, without trashed videos or chapters", async () => {
    const { t, sender, senderId } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const file = await exportFile(sender, wood);
    expect(file.folder.name).toBe("Woodworking");
    expect(file.folder.folders.map((f) => f.name)).toEqual(["Jigs"]);
    expect(folderFileYoutubeIds(file)).toEqual([ID_A, ID_B]);
    expect(file.folder.videos[0]).toMatchObject({ notes: "Great intro", timestamps: [{ seconds: 42, label: "at 42" }] });
    expect(file.folder.videos[0]!.tags).toBeUndefined();
    expect((await exportFile(sender, wood, true)).folder.videos[0]!.tags).toEqual(["tools"]);
  });

  it("exports a selection as one folder", async () => {
    const { t, sender, senderId } = await setup();
    const a = await insertVideo(t, senderId, ID_A);
    const b = await insertVideo(t, senderId, ID_B);
    const result = await sender.action(api.folderFiles.exportVideos, {
      videoIds: [a, b],
      name: "For Dad",
      includes: { notes: true, timestamps: true, tags: false },
    });
    expect(result.ok && result.file.folder).toMatchObject({ name: "For Dad", folders: [] });
    expect(result.ok && result.file.folder.videos.length).toBe(2);
  });

  it("won't export someone else's folder or videos", async () => {
    const { t, sender, senderId, recipient } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    await expect(
      recipient.action(api.folderFiles.exportFolder, { folderId: wood, includes: { notes: true, timestamps: true, tags: true } }),
    ).rejects.toThrow();
    const a = await videoByYoutubeId(t, senderId, ID_A);
    const result = await recipient.action(api.folderFiles.exportVideos, {
      videoIds: [a!._id],
      name: "Stolen",
      includes: { notes: true, timestamps: true, tags: true },
    });
    expect(result.ok).toBe(false);
  });
});

describe("folderFiles import", () => {
  it("imports into a new folder tree, not into Just Added", async () => {
    const { t, sender, senderId, recipient, recipientId } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const file = await exportFile(sender, wood, true);
    const { importId, rootFolderId } = await runImport(recipient, file);

    const folders = await recipient.query(api.folders.list);
    expect(folders.map((f) => [f.name, f.depth])).toEqual([
      ["Woodworking", 0],
      ["Jigs", 1],
    ]);
    const a = await videoByYoutubeId(t, recipientId, ID_A);
    expect(a).toMatchObject({ folderId: rootFolderId, notes: "Great intro", title: `Title ${ID_A}`, favorite: false, metadataState: "pending" });
    expect(a!.addedAt).toBeUndefined();
    expect(a!.searchText).toContain("Great intro");
    const detail = await recipient.query(api.videos.get, { videoId: a!._id });
    expect(detail.bookmarks.map((b) => b.seconds)).toEqual([42]);
    expect(await recipient.query(api.videos.listJustAdded, { since: 0 })).toEqual([]);

    const summary = await recipient.query(api.folderFiles.importSummary, { importId });
    expect(summary).toMatchObject({ state: "done", counts: { added: 2, existing: 0, restored: 0 }, timestampsAdded: 3 });
  });

  it("leaves a video the recipient has where it is, keeps their notes, and adds new timestamps", async () => {
    const { t, sender, senderId, recipient, recipientId } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const shop = await recipient.mutation(api.folders.create, { name: "Shop" });
    const mineA = await insertVideo(t, recipientId, ID_A, { folderId: shop, notes: "mine", timestamps: [42] });
    const mineB = await insertVideo(t, recipientId, ID_B, { deletedAt: 5, timestamps: [10] }); // in Trash, from the Inbox
    const file = await exportFile(sender, wood);

    const preview = await recipient.query(api.folderFiles.previewImport, { youtubeIds: folderFileYoutubeIds(file) });
    expect(preview).toEqual({ inLibrary: 1, inTrash: 1 });

    const { importId } = await runImport(recipient, file);
    const a = await t.run((ctx) => ctx.db.get(mineA));
    expect(a).toMatchObject({ folderId: shop, notes: "mine" });
    const b = await t.run((ctx) => ctx.db.get(mineB));
    expect(b!.deletedAt).toBeUndefined();
    expect(b!.addedAt).toBeUndefined();
    const jigs = (await recipient.query(api.folders.list)).find((f) => f.name === "Jigs")!;
    expect(b!.folderId).toBe(jigs._id);
    const bDetail = await recipient.query(api.videos.get, { videoId: mineB });
    expect(bDetail.bookmarks.filter((x) => x.source === "user").map((x) => x.seconds)).toEqual([10, 20]);

    const summary = await recipient.query(api.folderFiles.importSummary, { importId });
    expect(summary.counts).toMatchObject({ added: 0, existing: 1, restored: 1 });
    expect(summary.existing).toEqual([{ videoId: mineA, title: `Title ${ID_A}`, folderId: shop }]);
  });

  it("merges into same-name folders at every level, or imports as new", async () => {
    const { t, sender, senderId, recipient } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const myWood = await recipient.mutation(api.folders.create, { name: "woodworking " });
    const myJigs = await recipient.mutation(api.folders.create, { name: "JIGS", parentId: myWood });
    const file = await exportFile(sender, wood);

    const merged = await runImport(recipient, file, { mode: "merge" });
    expect(merged.rootFolderId).toBe(myWood);
    expect((await recipient.query(api.folders.list)).length).toBe(2);
    expect((await recipient.query(api.videos.listByFolder, { folderId: myJigs })).length).toBe(1);

    const fresh = await runImport(recipient, file, { mode: "new" });
    const root = (await recipient.query(api.folders.list)).find((f) => f._id === fresh.rootFolderId)!;
    expect(root.name).toBe("Woodworking (2)");
  });

  it("refuses a destination where the tree doesn't fit", async () => {
    const { t, sender, senderId, recipient } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const top = await recipient.mutation(api.folders.create, { name: "Top" });
    const mid = await recipient.mutation(api.folders.create, { name: "Mid", parentId: top });
    const file = await exportFile(sender, wood);
    const plan = planImport(file, { tags: false });
    await expect(
      recipient.mutation(api.folderFiles.startImport, { destinationId: mid, mode: "merge", skeleton: plan.skeleton }),
    ).rejects.toThrow(/3 levels/);
    const ok = await recipient.mutation(api.folderFiles.startImport, { destinationId: top, mode: "merge", skeleton: plan.skeleton });
    expect(ok.importId).toBeDefined();
  });

  it("refuses invalid videos and other users' imports", async () => {
    const { t, sender, senderId, recipient } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const plan = planImport(await exportFile(sender, wood), { tags: false });
    const { importId } = await recipient.mutation(api.folderFiles.startImport, { mode: "merge", skeleton: plan.skeleton });
    await expect(
      recipient.mutation(api.folderFiles.importVideos, {
        importId,
        items: [{ folderKey: "0", video: { youtubeId: "bad", title: "", channelTitle: "" } }],
      }),
    ).rejects.toThrow();
    await expect(
      recipient.mutation(api.folderFiles.importVideos, { importId, items: [{ folderKey: "9", video: plan.videos[0]!.video }] }),
    ).rejects.toThrow();
    await expect(sender.mutation(api.folderFiles.importVideos, { importId, items: plan.videos.slice(0, 1) })).rejects.toThrow();
    await expect(sender.query(api.folderFiles.importSummary, { importId })).rejects.toThrow();
  });

  it("Undo Import removes created folders, Trashes added videos, and re-Trashes restored ones", async () => {
    const { t, sender, senderId, recipient, recipientId } = await setup();
    const { wood } = await senderLibrary(t, sender, senderId);
    const shop = await recipient.mutation(api.folders.create, { name: "Shop" });
    const mineA = await insertVideo(t, recipientId, ID_A, { folderId: shop, notes: "" });
    const old = await recipient.mutation(api.folders.create, { name: "Old" });
    const mineB = await insertVideo(t, recipientId, ID_B, { folderId: old, deletedAt: 5 });
    const file = await exportFile(sender, wood);
    // A brand-new video too: add one only the file has.
    file.folder.videos.push({ youtubeId: "ddddddddddd", title: "New one", channelTitle: "C", isShort: false });

    const { importId } = await runImport(recipient, file);
    await recipient.mutation(api.folderFiles.undoImport, { importId });
    await t.finishAllScheduledFunctions(() => {});

    const names = (await recipient.query(api.folders.list)).map((f) => f.name).sort();
    expect(names).toEqual(["Old", "Shop"]);
    const a = await t.run((ctx) => ctx.db.get(mineA));
    expect(a).toMatchObject({ folderId: shop, notes: "Great intro" }); // notes it added stay
    expect(a!.deletedAt).toBeUndefined();
    const b = await t.run((ctx) => ctx.db.get(mineB));
    expect(b!.deletedAt).toBeDefined();
    expect(b!.folderId).toBe(old);
    const added = await videoByYoutubeId(t, recipientId, "ddddddddddd");
    expect(added!.deletedAt).toBeDefined();
    expect(added!.folderId).toBeUndefined();
    expect((await recipient.query(api.folderFiles.importSummary, { importId })).state).toBe("undone");
  });
});
