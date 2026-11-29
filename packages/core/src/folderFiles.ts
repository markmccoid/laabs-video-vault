/**
 * Folder Files (`.vfolder`): the file format for sharing a folder or a
 * selection of videos with another user. See docs/folder-files-plan.md and
 * docs/adr/0004.
 *
 * The file carries its own format version (FOLDER_FILE_VERSION), separate from
 * the app version. Bump it only when the file's shape changes, and add an
 * upgrader to UPGRADES so older files keep importing.
 */
import { MAX_FOLDER_DEPTH } from "./folders";
import { checkFolderName, checkTagName, MAX_FOLDER_NAME_LENGTH } from "./names";
import { SHORT_TAG_NAME } from "./search";
import { MAX_TIMESTAMP_LABEL, timestampLabel, timestampSeconds } from "./shelf";
import { isValidVideoId } from "./youtube";

export const FOLDER_FILE_FORMAT = "laabs-video-vault/folder";
export const FOLDER_FILE_VERSION = 1;
export const FOLDER_FILE_EXTENSION = "vfolder";
export const FOLDER_FILE_MIME = "application/vnd.laabs-video-vault.folder+json";
/** iOS Uniform Type Identifier declared in apps/mobile/app.json. */
export const FOLDER_FILE_UTI = "com.markmccoid.laabs-video-vault.vfolder";

export const MAX_FOLDER_FILE_VIDEOS = 1000;
export const MAX_FOLDER_FILE_FOLDERS = 200;
export const MAX_FILE_NOTES_LENGTH = 20_000;
export const MAX_FILE_TIMESTAMPS_PER_VIDEO = 200;
export const MAX_FILE_TAGS_PER_VIDEO = 50;
export const MAX_FILE_TITLE_LENGTH = 300;
/** Longest file accepted, in characters (well above 1,000 videos with long notes). */
export const MAX_FOLDER_FILE_CHARS = 30_000_000;
/** Name a selection export gets unless the sender changes it. */
export const DEFAULT_SELECTION_FOLDER_NAME = "Shared videos";

export type FolderFileIncludes = { notes: boolean; timestamps: boolean; tags: boolean };

export const DEFAULT_FOLDER_FILE_INCLUDES: FolderFileIncludes = { notes: true, timestamps: true, tags: false };

export type FolderFileTimestamp = { seconds: number; label: string };

export type FolderFileVideo = {
  youtubeId: string;
  title: string;
  channelTitle: string;
  durationSec?: number;
  isShort: boolean;
  notes?: string;
  timestamps?: FolderFileTimestamp[];
  tags?: string[];
};

export type FolderFileFolder = {
  name: string;
  color?: string;
  icon?: string;
  videos: FolderFileVideo[];
  folders: FolderFileFolder[];
};

export type FolderFile = {
  format: typeof FOLDER_FILE_FORMAT;
  version: typeof FOLDER_FILE_VERSION;
  exportedAt: string;
  includes: FolderFileIncludes;
  folder: FolderFileFolder;
};

// ─── Export ──────────────────────────────────────────────────────────────────

/** A video as the library has it, before the export toggles are applied. */
export type ExportSourceVideo = {
  youtubeId: string;
  title: string;
  channelTitle: string;
  durationSec?: number;
  isShort: boolean;
  notes: string;
  /** The user's own Timestamps only (never chapters). */
  timestamps: FolderFileTimestamp[];
  tags: string[];
};

export type ExportSourceFolder = {
  name: string;
  color?: string;
  icon?: string;
  videos: ExportSourceVideo[];
  folders: ExportSourceFolder[];
};

export type BuildResult = { ok: true; file: FolderFile } | { ok: false; reason: string };

function countSourceVideos(f: ExportSourceFolder): number {
  return f.videos.length + f.folders.reduce((n, c) => n + countSourceVideos(c), 0);
}

function exportVideo(v: ExportSourceVideo, includes: FolderFileIncludes): FolderFileVideo {
  const out: FolderFileVideo = {
    youtubeId: v.youtubeId,
    title: v.title.slice(0, MAX_FILE_TITLE_LENGTH),
    channelTitle: v.channelTitle.slice(0, MAX_FILE_TITLE_LENGTH),
    isShort: v.isShort,
  };
  if (v.durationSec !== undefined) out.durationSec = v.durationSec;
  if (includes.notes && v.notes.trim()) out.notes = v.notes.slice(0, MAX_FILE_NOTES_LENGTH);
  if (includes.timestamps && v.timestamps.length) {
    out.timestamps = [...v.timestamps]
      .sort((a, b) => a.seconds - b.seconds)
      .slice(0, MAX_FILE_TIMESTAMPS_PER_VIDEO)
      .map((t) => ({ seconds: timestampSeconds(t.seconds), label: timestampLabel(t.label, t.seconds) }));
  }
  if (includes.tags) {
    const tags = v.tags.filter((t) => t.toLowerCase() !== SHORT_TAG_NAME).slice(0, MAX_FILE_TAGS_PER_VIDEO);
    if (tags.length) out.tags = tags;
  }
  return out;
}

function exportFolder(f: ExportSourceFolder, includes: FolderFileIncludes): FolderFileFolder {
  const out: FolderFileFolder = {
    name: f.name,
    videos: f.videos.map((v) => exportVideo(v, includes)),
    folders: f.folders.map((c) => exportFolder(c, includes)),
  };
  if (f.color) out.color = f.color;
  if (f.icon) out.icon = f.icon;
  return out;
}

/** Build a Folder File, applying the export toggles. Refuses more than MAX_FOLDER_FILE_VIDEOS videos. */
export function buildFolderFile(
  folder: ExportSourceFolder,
  includes: FolderFileIncludes,
  now: Date = new Date(),
): BuildResult {
  const count = countSourceVideos(folder);
  if (count > MAX_FOLDER_FILE_VIDEOS) {
    return {
      ok: false,
      reason: `A folder file can hold at most ${MAX_FOLDER_FILE_VIDEOS.toLocaleString("en-US")} videos. This one has ${count.toLocaleString("en-US")}.`,
    };
  }
  return {
    ok: true,
    file: {
      format: FOLDER_FILE_FORMAT,
      version: FOLDER_FILE_VERSION,
      exportedAt: now.toISOString(),
      includes: { ...includes },
      folder: exportFolder(folder, includes),
    },
  };
}

export function serializeFolderFile(file: FolderFile): string {
  return JSON.stringify(file, null, 2);
}

/** "Woodworking.vfolder", with characters file systems reject replaced. */
export function folderFileName(folderName: string): string {
  const base = folderName.replace(/[/\\:*?"<>|\u0000-\u001f]/g, "-").trim().replace(/^\.+/, "") || "Folder";
  return `${base}.${FOLDER_FILE_EXTENSION}`;
}

// ─── Parse and validate ──────────────────────────────────────────────────────

export type ParseResult = { ok: true; file: FolderFile } | { ok: false; reason: string };

const NOT_A_FOLDER_FILE = "This isn't a LAABS Video Vault folder file.";
export const NEWER_VERSION_REASON =
  "This folder file was made by a newer version of LAABS Video Vault. Update the app to open it.";

/**
 * Upgraders from version N to N+1, keyed by N. Version 1 is the first, so
 * there are none yet. When the format changes: bump FOLDER_FILE_VERSION and
 * add `[old]: (file) => newShape`.
 */
const UPGRADES: Record<number, (file: Record<string, unknown>) => Record<string, unknown>> = {};

class Invalid extends Error {}

function fail(reason: string): never {
  throw new Invalid(reason);
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

function optionalShortString(v: unknown, what: string): string | undefined {
  if (v === undefined || v === null) return undefined;
  if (typeof v !== "string" || v.length > 64) fail(`A folder's ${what} isn't valid.`);
  return v || undefined;
}

function parseVideo(raw: unknown): FolderFileVideo {
  if (!isRecord(raw)) fail("A video in the file isn't valid.");
  const { youtubeId, title, channelTitle, durationSec, isShort, notes, timestamps, tags } = raw;
  if (typeof youtubeId !== "string" || !isValidVideoId(youtubeId)) fail("A video in the file has an invalid YouTube ID.");
  if (typeof title !== "string" || title.length > MAX_FILE_TITLE_LENGTH) fail(`Video ${youtubeId} has an invalid title.`);
  if (typeof channelTitle !== "string" || channelTitle.length > MAX_FILE_TITLE_LENGTH) {
    fail(`Video ${youtubeId} has an invalid channel name.`);
  }
  if (durationSec !== undefined && (typeof durationSec !== "number" || !Number.isFinite(durationSec) || durationSec < 0)) {
    fail(`Video ${youtubeId} has an invalid duration.`);
  }
  if (isShort !== undefined && typeof isShort !== "boolean") fail(`Video ${youtubeId} isn't valid.`);

  const video: FolderFileVideo = { youtubeId, title, channelTitle, isShort: isShort === true };
  if (durationSec !== undefined) video.durationSec = durationSec;

  if (notes !== undefined) {
    if (typeof notes !== "string" || notes.length > MAX_FILE_NOTES_LENGTH) fail(`Video ${youtubeId} has notes that are too long.`);
    if (notes.trim()) video.notes = notes;
  }
  if (timestamps !== undefined) {
    if (!Array.isArray(timestamps) || timestamps.length > MAX_FILE_TIMESTAMPS_PER_VIDEO) {
      fail(`Video ${youtubeId} has too many timestamps.`);
    }
    video.timestamps = timestamps.map((t) => {
      if (!isRecord(t) || typeof t.seconds !== "number" || !Number.isFinite(t.seconds) || t.seconds < 0) {
        fail(`Video ${youtubeId} has an invalid timestamp.`);
      }
      if (typeof t.label !== "string" || t.label.length > MAX_TIMESTAMP_LABEL * 2) {
        fail(`Video ${youtubeId} has a timestamp with an invalid description.`);
      }
      const seconds = timestampSeconds(t.seconds);
      return { seconds, label: timestampLabel(t.label, seconds) };
    });
    if (!video.timestamps.length) delete video.timestamps;
  }
  if (tags !== undefined) {
    if (!Array.isArray(tags) || tags.length > MAX_FILE_TAGS_PER_VIDEO) fail(`Video ${youtubeId} has too many tags.`);
    const names = new Set<string>();
    for (const t of tags) {
      const check = typeof t === "string" ? checkTagName(t) : null;
      if (!check?.ok) fail(`Video ${youtubeId} has an invalid tag.`);
      if (check.name !== SHORT_TAG_NAME) names.add(check.name);
    }
    if (names.size) video.tags = [...names];
  }
  return video;
}

type ParseState = { videos: number; folders: number; seen: Set<string> };

function parseFolder(raw: unknown, depth: number, state: ParseState): FolderFileFolder {
  if (!isRecord(raw)) fail("A folder in the file isn't valid.");
  if (depth >= MAX_FOLDER_DEPTH) fail(`Folders in the file are nested more than ${MAX_FOLDER_DEPTH} levels deep.`);
  if (++state.folders > MAX_FOLDER_FILE_FOLDERS) fail(`The file has more than ${MAX_FOLDER_FILE_FOLDERS} folders.`);

  const name = typeof raw.name === "string" ? checkFolderName(raw.name) : null;
  if (!name?.ok) fail(name && !name.ok ? `A folder in the file has an invalid name: ${name.reason}` : "A folder in the file has no name.");

  const videosRaw = raw.videos ?? [];
  const foldersRaw = raw.folders ?? [];
  if (!Array.isArray(videosRaw) || !Array.isArray(foldersRaw)) fail(`Folder “${name.name}” isn't valid.`);

  state.videos += videosRaw.length;
  if (state.videos > MAX_FOLDER_FILE_VIDEOS) {
    fail(`A folder file can hold at most ${MAX_FOLDER_FILE_VIDEOS.toLocaleString("en-US")} videos.`);
  }

  const videos: FolderFileVideo[] = [];
  for (const v of videosRaw) {
    const video = parseVideo(v);
    // A video lives in one folder: the first time it appears wins.
    if (state.seen.has(video.youtubeId)) continue;
    state.seen.add(video.youtubeId);
    videos.push(video);
  }

  const folder: FolderFileFolder = {
    name: name.name,
    videos,
    folders: foldersRaw.map((c) => parseFolder(c, depth + 1, state)),
  };
  const color = optionalShortString(raw.color, "color");
  const icon = optionalShortString(raw.icon, "icon");
  if (color) folder.color = color;
  if (icon) folder.icon = icon;
  return folder;
}

/**
 * Read a `.vfolder` file's text. Validates everything and refuses the whole
 * file on any problem. Older format versions are upgraded; newer ones are
 * refused with NEWER_VERSION_REASON.
 */
export function parseFolderFile(text: string): ParseResult {
  try {
    if (text.length > MAX_FOLDER_FILE_CHARS) fail("This folder file is too large.");
    let raw: unknown;
    try {
      raw = JSON.parse(text);
    } catch {
      fail(NOT_A_FOLDER_FILE);
    }
    return { ok: true, file: validateFolderFile(raw) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.message };
    throw err;
  }
}

/** Validate an already-parsed file object (the backend uses this on what the apps send). */
export function validateFolderFile(raw: unknown): FolderFile {
  if (!isRecord(raw) || raw.format !== FOLDER_FILE_FORMAT) fail(NOT_A_FOLDER_FILE);
  let version = raw.version;
  if (typeof version !== "number" || !Number.isInteger(version) || version < 1) fail(NOT_A_FOLDER_FILE);
  if (version > FOLDER_FILE_VERSION) fail(NEWER_VERSION_REASON);

  let file: Record<string, unknown> = raw;
  while (version < FOLDER_FILE_VERSION) {
    const upgrade = UPGRADES[version];
    if (!upgrade) fail(NOT_A_FOLDER_FILE);
    file = upgrade(file);
    version++;
  }

  const inc = file.includes;
  const includes: FolderFileIncludes = {
    notes: isRecord(inc) && inc.notes === true,
    timestamps: isRecord(inc) && inc.timestamps === true,
    tags: isRecord(inc) && inc.tags === true,
  };
  const exportedAt = typeof file.exportedAt === "string" ? file.exportedAt.slice(0, 40) : "";
  const state: ParseState = { videos: 0, folders: 0, seen: new Set() };
  const folder = parseFolder(file.folder, 0, state);
  return { format: FOLDER_FILE_FORMAT, version: FOLDER_FILE_VERSION, exportedAt, includes, folder };
}

/** Wraps validateFolderFile as a result instead of a throw. */
export function checkFolderFile(raw: unknown): ParseResult {
  try {
    return { ok: true, file: validateFolderFile(raw) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.message };
    throw err;
  }
}

/** Validate one video sent in an import batch. Returns a reason when it's invalid. */
export function checkFolderFileVideo(raw: unknown): { ok: true; video: FolderFileVideo } | { ok: false; reason: string } {
  try {
    return { ok: true, video: parseVideo(raw) };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.message };
    throw err;
  }
}

// ─── Stats, preview, and import planning ─────────────────────────────────────

export type FolderFileStats = {
  videoCount: number;
  /** Folders, including the top one. */
  folderCount: number;
  /** Levels the tree spans (a folder with no subfolders = 1). */
  height: number;
  /** Extras the file actually carries (not just the toggles it was made with). */
  carries: FolderFileIncludes;
};

export function folderFileStats(file: FolderFile): FolderFileStats {
  const stats: FolderFileStats = {
    videoCount: 0,
    folderCount: 0,
    height: 0,
    carries: { notes: false, timestamps: false, tags: false },
  };
  const walk = (f: FolderFileFolder, level: number) => {
    stats.folderCount++;
    stats.height = Math.max(stats.height, level);
    stats.videoCount += f.videos.length;
    for (const v of f.videos) {
      if (v.notes) stats.carries.notes = true;
      if (v.timestamps?.length) stats.carries.timestamps = true;
      if (v.tags?.length) stats.carries.tags = true;
    }
    f.folders.forEach((c) => walk(c, level + 1));
  };
  walk(file.folder, 1);
  return stats;
}

/** Every YouTube ID in the file. */
export function folderFileYoutubeIds(file: FolderFile): string[] {
  const out: string[] = [];
  const walk = (f: FolderFileFolder) => {
    for (const v of f.videos) out.push(v.youtubeId);
    f.folders.forEach(walk);
  };
  walk(file.folder);
  return out;
}

/** How Merge compares folder names: ignoring case and surrounding or repeated spaces. */
export function folderMatchKey(name: string): string {
  return name.trim().replace(/\s+/g, " ").toLowerCase();
}

/**
 * Can a tree `height` levels tall go under a folder at `parentDepth`
 * (undefined = top level) within the depth limit? Merging into a same-name
 * folder at that spot is the same check, since it sits at the same depth.
 */
export function canImportUnder(parentDepth: number | undefined, height: number): boolean {
  const topDepth = parentDepth === undefined ? 0 : parentDepth + 1;
  return topDepth + height <= MAX_FOLDER_DEPTH;
}

/** "Name (2)", "Name (3)", … — the first that doesn't clash with `siblingNames`. */
export function uniqueFolderName(name: string, siblingNames: string[]): string {
  const taken = new Set(siblingNames.map(folderMatchKey));
  if (!taken.has(folderMatchKey(name))) return name;
  for (let n = 2; ; n++) {
    const suffix = ` (${n})`;
    const candidate = name.slice(0, MAX_FOLDER_NAME_LENGTH - suffix.length).trimEnd() + suffix;
    if (!taken.has(folderMatchKey(candidate))) return candidate;
  }
}

/** The folder tree without videos, as startImport takes it. `key` identifies each folder in later batches. */
export type ImportFolderSkeleton = {
  key: string;
  name: string;
  color?: string;
  icon?: string;
  folders: ImportFolderSkeleton[];
};

export type ImportVideoItem = { folderKey: string; video: FolderFileVideo };

/**
 * Split a file into the folder skeleton (sent once) and the videos (sent in
 * batches), each video tagged with its folder's key. `rootName` renames the
 * top folder (the recipient's choice in the import preview).
 */
export function planImport(
  file: FolderFile,
  opts: { tags: boolean; rootName?: string },
): { skeleton: ImportFolderSkeleton; videos: ImportVideoItem[] } {
  const videos: ImportVideoItem[] = [];
  const walk = (f: FolderFileFolder, key: string): ImportFolderSkeleton => {
    for (const v of f.videos) {
      const video = { ...v };
      if (!opts.tags) delete video.tags;
      videos.push({ folderKey: key, video });
    }
    const node: ImportFolderSkeleton = {
      key,
      name: f.name,
      folders: f.folders.map((c, i) => walk(c, `${key}/${i}`)),
    };
    if (f.color) node.color = f.color;
    if (f.icon) node.icon = f.icon;
    return node;
  };
  const skeleton = walk(file.folder, "0");
  const rename = opts.rootName === undefined ? null : checkFolderName(opts.rootName);
  if (rename?.ok) skeleton.name = rename.name;
  return { skeleton, videos };
}

/** Split a list into batches of `size`. */
export function chunk<T>(items: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

/** Videos per importVideos call. */
export const IMPORT_BATCH_SIZE = 50;

// ─── Import rules for videos already in the library ──────────────────────────

/** An existing video keeps its own notes, and takes the incoming ones only if it has none. */
export function notesAfterImport(existing: string, incoming: string | undefined): string | undefined {
  if (existing.trim() || !incoming?.trim()) return undefined;
  return incoming;
}

/** Incoming Timestamps to add: skip any at the same second as one already there (or earlier in the list). */
export function timestampsToAdd(existingSeconds: number[], incoming: FolderFileTimestamp[] | undefined): FolderFileTimestamp[] {
  const taken = new Set(existingSeconds.map(timestampSeconds));
  const out: FolderFileTimestamp[] = [];
  for (const t of incoming ?? []) {
    const seconds = timestampSeconds(t.seconds);
    if (taken.has(seconds)) continue;
    taken.add(seconds);
    out.push({ seconds, label: timestampLabel(t.label, seconds) });
  }
  return out;
}

export type SkeletonCheck =
  | { ok: true; skeleton: ImportFolderSkeleton; height: number; folderCount: number }
  | { ok: false; reason: string };

/** Validate a folder skeleton sent to startImport (names, depth, folder count, unique keys). */
export function checkImportSkeleton(raw: unknown): SkeletonCheck {
  const keys = new Set<string>();
  let folderCount = 0;
  let height = 0;
  const walk = (node: unknown, level: number): ImportFolderSkeleton => {
    if (!isRecord(node) || typeof node.key !== "string" || node.key.length > 64 || keys.has(node.key)) {
      fail("The folder list isn't valid.");
    }
    keys.add(node.key);
    if (level > MAX_FOLDER_DEPTH) fail(`Folders in the file are nested more than ${MAX_FOLDER_DEPTH} levels deep.`);
    if (++folderCount > MAX_FOLDER_FILE_FOLDERS) fail(`The file has more than ${MAX_FOLDER_FILE_FOLDERS} folders.`);
    height = Math.max(height, level);
    const name = typeof node.name === "string" ? checkFolderName(node.name) : null;
    if (!name?.ok) fail("A folder in the file has an invalid name.");
    const children = node.folders ?? [];
    if (!Array.isArray(children)) fail("The folder list isn't valid.");
    const out: ImportFolderSkeleton = { key: node.key, name: name.name, folders: children.map((c) => walk(c, level + 1)) };
    const color = optionalShortString(node.color, "color");
    const icon = optionalShortString(node.icon, "icon");
    if (color) out.color = color;
    if (icon) out.icon = icon;
    return out;
  };
  try {
    const skeleton = walk(raw, 1);
    return { ok: true, skeleton, height, folderCount };
  } catch (err) {
    if (err instanceof Invalid) return { ok: false, reason: err.message };
    throw err;
  }
}
