import { describe, expect, it } from "vitest";
import {
  buildFolderFile,
  canImportUnder,
  checkFolderFileVideo,
  DEFAULT_FOLDER_FILE_INCLUDES,
  FOLDER_FILE_FORMAT,
  FOLDER_FILE_VERSION,
  folderFileName,
  folderFileStats,
  folderFileYoutubeIds,
  folderMatchKey,
  MAX_FOLDER_FILE_VIDEOS,
  NEWER_VERSION_REASON,
  notesAfterImport,
  parseFolderFile,
  planImport,
  serializeFolderFile,
  timestampsToAdd,
  uniqueFolderName,
  type ExportSourceFolder,
  type ExportSourceVideo,
} from "./folderFiles";

const ID_A = "aaaaaaaaaaa";
const ID_B = "bbbbbbbbbbb";
const ID_C = "ccccccccccc";

function video(youtubeId: string, extra: Partial<ExportSourceVideo> = {}): ExportSourceVideo {
  return {
    youtubeId,
    title: `Title ${youtubeId}`,
    channelTitle: "Channel",
    durationSec: 300,
    isShort: false,
    notes: "my notes",
    timestamps: [{ seconds: 42.7, label: "  the   good bit " }],
    tags: ["jigs", "short"],
    ...extra,
  };
}

const source: ExportSourceFolder = {
  name: "Woodworking",
  color: "#c0803a",
  videos: [video(ID_A)],
  folders: [{ name: "Jigs", videos: [video(ID_B)], folders: [{ name: "Sleds", videos: [video(ID_C)], folders: [] }] }],
};

function build(includes = DEFAULT_FOLDER_FILE_INCLUDES) {
  const result = buildFolderFile(source, includes, new Date("2026-11-25T00:00:00Z"));
  if (!result.ok) throw new Error(result.reason);
  return result.file;
}

function roundTrip(text: string) {
  const parsed = parseFolderFile(text);
  if (!parsed.ok) throw new Error(parsed.reason);
  return parsed.file;
}

describe("buildFolderFile", () => {
  it("applies the toggles: notes and timestamps by default, never tags or the short tag", () => {
    const file = build();
    expect(file.format).toBe(FOLDER_FILE_FORMAT);
    expect(file.version).toBe(FOLDER_FILE_VERSION);
    const v = file.folder.videos[0]!;
    expect(v.notes).toBe("my notes");
    expect(v.timestamps).toEqual([{ seconds: 42, label: "the good bit" }]);
    expect(v.tags).toBeUndefined();

    const withTags = build({ notes: false, timestamps: false, tags: true }).folder.videos[0]!;
    expect(withTags.notes).toBeUndefined();
    expect(withTags.timestamps).toBeUndefined();
    expect(withTags.tags).toEqual(["jigs"]);
  });

  it("keeps folder color and the nested tree", () => {
    const file = build();
    expect(file.folder.color).toBe("#c0803a");
    expect(file.folder.folders[0]!.folders[0]!.name).toBe("Sleds");
  });

  it("refuses more than the video limit", () => {
    const many = Array.from({ length: MAX_FOLDER_FILE_VIDEOS + 1 }, (_, i) => video(String(i).padStart(11, "x")));
    const result = buildFolderFile({ name: "Big", videos: many, folders: [] }, DEFAULT_FOLDER_FILE_INCLUDES);
    expect(result.ok).toBe(false);
  });
});

describe("parseFolderFile", () => {
  it("round-trips a built file", () => {
    const file = build({ notes: true, timestamps: true, tags: true });
    expect(roundTrip(serializeFolderFile(file))).toEqual(file);
  });

  it("refuses text that isn't a folder file", () => {
    expect(parseFolderFile("not json").ok).toBe(false);
    expect(parseFolderFile(JSON.stringify({ format: "other", version: 1 })).ok).toBe(false);
  });

  it("refuses a newer format version with an update message", () => {
    const file = { ...build(), version: FOLDER_FILE_VERSION + 1 };
    expect(parseFolderFile(JSON.stringify(file))).toEqual({ ok: false, reason: NEWER_VERSION_REASON });
  });

  it("refuses the whole file when one video is invalid", () => {
    const file = build();
    file.folder.folders[0]!.videos[0]!.youtubeId = "nope";
    const result = parseFolderFile(JSON.stringify(file));
    expect(result.ok).toBe(false);
  });

  it("refuses trees deeper than the folder limit", () => {
    const file = build();
    file.folder.folders[0]!.folders[0]!.folders.push({ name: "Too deep", videos: [], folders: [] });
    expect(parseFolderFile(JSON.stringify(file)).ok).toBe(false);
  });

  it("refuses invalid folder names", () => {
    const file = build();
    file.folder.name = "   ";
    expect(parseFolderFile(JSON.stringify(file)).ok).toBe(false);
  });

  it("refuses more than the video limit", () => {
    const file = build();
    file.folder.videos = Array.from({ length: MAX_FOLDER_FILE_VIDEOS + 1 }, (_, i) => ({
      youtubeId: String(i).padStart(11, "x"),
      title: "t",
      channelTitle: "c",
      isShort: false,
    }));
    expect(parseFolderFile(JSON.stringify(file)).ok).toBe(false);
  });

  it("keeps only the first copy of a video that appears twice", () => {
    const file = build();
    file.folder.folders[0]!.videos.push({ ...file.folder.videos[0]! });
    const parsed = roundTrip(JSON.stringify(file));
    expect(folderFileYoutubeIds(parsed)).toEqual([ID_A, ID_B, ID_C]);
  });

  it("drops the short tag and lowercases tags", () => {
    const file = build({ notes: false, timestamps: false, tags: true });
    file.folder.videos[0]!.tags = ["Jigs", "short", "#Tools"];
    expect(roundTrip(JSON.stringify(file)).folder.videos[0]!.tags).toEqual(["jigs", "tools"]);
  });
});

describe("checkFolderFileVideo", () => {
  it("validates a single batch item", () => {
    expect(checkFolderFileVideo({ youtubeId: ID_A, title: "t", channelTitle: "c", isShort: false }).ok).toBe(true);
    expect(checkFolderFileVideo({ youtubeId: "bad", title: "t", channelTitle: "c" }).ok).toBe(false);
  });
});

describe("stats and planning", () => {
  it("counts videos, folders, height, and what the file carries", () => {
    expect(folderFileStats(build())).toEqual({
      videoCount: 3,
      folderCount: 3,
      height: 3,
      carries: { notes: true, timestamps: true, tags: false },
    });
  });

  it("checks depth fit", () => {
    expect(canImportUnder(undefined, 3)).toBe(true);
    expect(canImportUnder(0, 3)).toBe(false);
    expect(canImportUnder(0, 2)).toBe(true);
    expect(canImportUnder(1, 1)).toBe(true);
    expect(canImportUnder(2, 1)).toBe(false);
  });

  it("renames the top folder when asked", () => {
    expect(planImport(build(), { tags: false, rootName: "  From   Dad " }).skeleton.name).toBe("From Dad");
    expect(planImport(build(), { tags: false, rootName: "  " }).skeleton.name).toBe("Woodworking");
  });

  it("plans folder keys and can drop tags", () => {
    const plan = planImport(build({ notes: true, timestamps: true, tags: true }), { tags: false });
    expect(plan.skeleton.key).toBe("0");
    expect(plan.skeleton.folders[0]!.key).toBe("0/0");
    expect(plan.skeleton.folders[0]!.folders[0]!.key).toBe("0/0/0");
    expect(plan.videos.map((v) => v.folderKey)).toEqual(["0", "0/0", "0/0/0"]);
    expect(plan.videos.every((v) => v.video.tags === undefined)).toBe(true);
  });
});

describe("names", () => {
  it("matches folder names ignoring case and spaces", () => {
    expect(folderMatchKey("  Wood   Working ")).toBe(folderMatchKey("wood working"));
  });

  it("finds a free name", () => {
    expect(uniqueFolderName("Jigs", ["Tools"])).toBe("Jigs");
    expect(uniqueFolderName("Jigs", ["jigs", "Jigs (2)"])).toBe("Jigs (3)");
  });

  it("makes safe file names", () => {
    expect(folderFileName("Wood/Metal: tips?")).toBe("Wood-Metal- tips-.vfolder");
    expect(folderFileName("...")).toBe("Folder.vfolder");
  });
});

describe("rules for videos already in the library", () => {
  it("takes incoming notes only when there are none", () => {
    expect(notesAfterImport("", "theirs")).toBe("theirs");
    expect(notesAfterImport("mine", "theirs")).toBeUndefined();
    expect(notesAfterImport("", "  ")).toBeUndefined();
  });

  it("skips timestamps at the same second", () => {
    expect(
      timestampsToAdd([10], [
        { seconds: 10.4, label: "dup" },
        { seconds: 20, label: "new" },
        { seconds: 20.9, label: "dup in file" },
      ]),
    ).toEqual([{ seconds: 20, label: "new" }]);
  });
});

describe("checkImportSkeleton", () => {
  it("accepts a planned skeleton and reports its height", async () => {
    const { checkImportSkeleton } = await import("./folderFiles");
    const result = checkImportSkeleton(planImport(build(), { tags: true }).skeleton);
    expect(result).toMatchObject({ ok: true, height: 3, folderCount: 3 });
  });

  it("refuses duplicate keys and bad names", async () => {
    const { checkImportSkeleton } = await import("./folderFiles");
    expect(checkImportSkeleton({ key: "0", name: "A", folders: [{ key: "0", name: "B", folders: [] }] }).ok).toBe(false);
    expect(checkImportSkeleton({ key: "0", name: "", folders: [] }).ok).toBe(false);
  });
});
