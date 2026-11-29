/**
 * Reading and saving `.vfolder` files on the Mac (docs/folder-files-plan.md).
 * The Mac app uses Rust commands (src-tauri/src/lib.rs); the browser dev mode
 * falls back to a download and a file input.
 */
import { FOLDER_FILE_EXTENSION, FOLDER_FILE_MIME, folderFileName, serializeFolderFile, type FolderFile } from "@lvv/core";
import { invoke, isTauri } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWebview } from "@tauri-apps/api/webview";

/** Save dialog, then write. Resolves false if the user cancelled. */
export async function saveFolderFile(file: FolderFile): Promise<boolean> {
  const fileName = folderFileName(file.folder.name);
  const contents = serializeFolderFile(file);
  if (isTauri()) return await invoke<boolean>("save_folder_file", { fileName, contents });
  const url = URL.createObjectURL(new Blob([contents], { type: FOLDER_FILE_MIME }));
  const a = Object.assign(document.createElement("a"), { href: url, download: fileName });
  a.click();
  URL.revokeObjectURL(url);
  return true;
}

export async function readFolderFilePath(path: string): Promise<string> {
  return await invoke<string>("read_folder_file", { path });
}

/** The Open panel, via a file input. Resolves the file's text, or null if cancelled. */
export function pickFolderFile(): Promise<string | null> {
  return new Promise((resolve) => {
    const input = Object.assign(document.createElement("input"), { type: "file", accept: `.${FOLDER_FILE_EXTENSION}` });
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return resolve(null);
      file.text().then(resolve, () => resolve(null));
    });
    input.addEventListener("cancel", () => resolve(null));
    input.click();
  });
}

export const isFolderFilePath = (path: string) => path.toLowerCase().endsWith(`.${FOLDER_FILE_EXTENSION}`);

/**
 * Call `onOpen` with the text of each `.vfolder` file Finder opens in the app
 * (double-click, Open With) or the user drops on the window. Returns a cleanup.
 */
export function watchIncomingFolderFiles(onOpen: (text: string) => void, onError: (message: string) => void): () => void {
  if (!isTauri()) return () => {};
  let disposed = false;
  const cleanups: (() => void)[] = [];

  const readPaths = async (paths: string[]) => {
    for (const path of paths.filter(isFolderFilePath)) {
      try {
        const text = await readFolderFilePath(path);
        if (!disposed) onOpen(text);
      } catch (err) {
        if (!disposed) onError(err instanceof Error ? err.message : String(err));
      }
    }
  };
  const takeOpened = () => void invoke<string[]>("take_opened_folder_files").then(readPaths, () => {});

  takeOpened(); // Opened before the page was ready.
  void listen("folder-files-opened", takeOpened).then((un) => (disposed ? un() : cleanups.push(un)));
  void getCurrentWebview()
    .onDragDropEvent((e) => {
      if (e.payload.type === "drop") void readPaths(e.payload.paths);
    })
    .then((un) => (disposed ? un() : cleanups.push(un)));

  return () => {
    disposed = true;
    cleanups.forEach((un) => un());
  };
}
