/**
 * Folder Files on iOS (docs/folder-files-plan.md): reading and writing
 * `.vfolder` files, and the pending import a file opened from outside the app
 * leaves for the signed-in app to pick up.
 */
import {
  FOLDER_FILE_EXTENSION,
  FOLDER_FILE_MIME,
  FOLDER_FILE_UTI,
  folderFileName,
  parseFolderFile,
  serializeFolderFile,
  type FolderFile,
  type ParseResult,
} from "@lvv/core";
import { File, Paths } from "expo-file-system";
import * as Sharing from "expo-sharing";
import { useEffect } from "react";
import { router } from "expo-router";

// ─── Pending import ──────────────────────────────────────────────────────────

let pending: string | null = null;
const listeners = new Set<() => void>();

/** A `.vfolder` file iOS handed the app (Files, Mail, AirDrop). The signed-in app opens it. */
export function setPendingImport(uri: string) {
  pending = uri;
  listeners.forEach((l) => l());
}

export function isFolderFileUrl(url: string): boolean {
  return url.startsWith("file://") && url.toLowerCase().split("?")[0]!.endsWith(`.${FOLDER_FILE_EXTENSION}`);
}

/**
 * Mount once inside the signed-in app. Opens the import preview for a file
 * opened while the app ran, or one opened before sign-in.
 */
export function usePendingImport() {
  useEffect(() => {
    const open = () => {
      if (!pending) return;
      const uri = pending;
      pending = null;
      router.push({ pathname: "/import", params: { uri } });
    };
    // After the first render, so the navigator is ready.
    const timer = setTimeout(open, 0);
    listeners.add(open);
    return () => {
      clearTimeout(timer);
      listeners.delete(open);
    };
  }, []);
}

// ─── Files ───────────────────────────────────────────────────────────────────

/**
 * Read and validate a Folder File. iOS copies files opened from other apps
 * into Documents/Inbox; that copy is removed once read.
 */
export async function readFolderFile(uri: string): Promise<ParseResult> {
  const file = new File(uri);
  let text: string;
  try {
    text = await file.text();
  } catch {
    return { ok: false, reason: "The file couldn't be opened." };
  }
  if (uri.includes("/Documents/Inbox/")) {
    try {
      file.delete();
    } catch {
      // Not worth failing over.
    }
  }
  return parseFolderFile(text);
}

/** Pick a `.vfolder` file in the Files picker. Null when cancelled. */
export async function pickFolderFile(): Promise<string | null> {
  const picked = await File.pickFileAsync({ mimeTypes: [FOLDER_FILE_MIME] });
  if (picked.canceled) return null;
  return picked.result.uri;
}

/** Write the file to the cache and open the share sheet. */
export async function shareFolderFile(file: FolderFile): Promise<void> {
  const out = new File(Paths.cache, folderFileName(file.folder.name));
  out.create({ overwrite: true });
  out.write(serializeFolderFile(file));
  await Sharing.shareAsync(out.uri, {
    UTI: FOLDER_FILE_UTI,
    mimeType: FOLDER_FILE_MIME,
    dialogTitle: `Share “${file.folder.name}”`,
  });
}
