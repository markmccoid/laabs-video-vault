import {
  canImportUnder,
  checkFolderName,
  chunk,
  DEFAULT_FOLDER_FILE_INCLUDES,
  DEFAULT_SELECTION_FOLDER_NAME,
  folderFileName,
  folderFileStats,
  folderFileYoutubeIds,
  folderMatchKey,
  folderPath,
  IMPORT_BATCH_SIZE,
  planImport,
  type FolderFile,
  type FolderFileFolder,
  type FolderFileIncludes,
} from "@lvv/core";
import { useAction, useMutation, useQuery } from "convex/react";
import { useEffect, useMemo, useState } from "react";
import { api, type FolderDoc, type Id } from "../lib/api";
import { errorMessage } from "../lib/errors";
import { saveFolderFile } from "../lib/folderFileIO";
import { Dialog } from "./Dialog";
import { FolderSelect } from "./FolderSelect";
import { useToast } from "./Toast";

// ─── Export ──────────────────────────────────────────────────────────────────

const INCLUDES_KEY = "lvv.exportIncludes";

/** The export toggles, remembered on this Mac. */
function useExportIncludes(): [FolderFileIncludes, (next: FolderFileIncludes) => void] {
  const [includes, setIncludes] = useState<FolderFileIncludes>(() => {
    try {
      return { ...DEFAULT_FOLDER_FILE_INCLUDES, ...(JSON.parse(localStorage.getItem(INCLUDES_KEY) ?? "{}") as Partial<FolderFileIncludes>) };
    } catch {
      return DEFAULT_FOLDER_FILE_INCLUDES;
    }
  });
  const set = (next: FolderFileIncludes) => {
    setIncludes(next);
    localStorage.setItem(INCLUDES_KEY, JSON.stringify(next));
  };
  return [includes, set];
}

/** Export a folder (with its subfolders) or a selection of videos as a Folder File. */
export function ExportDialog({
  folder,
  videoIds,
  onClose,
}: {
  folder?: FolderDoc;
  videoIds?: Id<"videos">[];
  onClose: () => void;
}) {
  const exportFolder = useAction(api.folderFiles.exportFolder);
  const exportVideos = useAction(api.folderFiles.exportVideos);
  const toast = useToast();
  const [includes, setIncludes] = useExportIncludes();
  const [name, setName] = useState(DEFAULT_SELECTION_FOLDER_NAME);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const finalName = folder ? folder.name : name.trim() || DEFAULT_SELECTION_FOLDER_NAME;

  const submit = async () => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const result = folder
        ? await exportFolder({ folderId: folder._id, includes })
        : await exportVideos({ videoIds: videoIds ?? [], name: finalName, includes });
      if (!result.ok) {
        setError(result.reason);
        setBusy(false);
        return;
      }
      if (await saveFolderFile(result.file)) {
        toast(`Exported ${folderFileName(result.file.folder.name)}`);
        onClose();
      } else {
        setBusy(false);
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const toggle = (key: keyof FolderFileIncludes, label: string, hint?: string) => (
    <label className="check-row">
      <input type="checkbox" checked={includes[key]} onChange={(e) => setIncludes({ ...includes, [key]: e.target.checked })} />
      <span>
        {label}
        {hint && <span className="meta"> · {hint}</span>}
      </span>
    </label>
  );

  const n = videoIds?.length ?? 0;
  return (
    <Dialog
      title={folder ? `Export “${folder.name}”` : `Export ${n === 1 ? "1 video" : `${n} videos`}`}
      onClose={onClose}
      onSubmit={submit}
      actions={
        <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy}>
            {busy ? "Exporting…" : "Export…"}
          </button>
        </>
      }
    >
      <div className="stack">
        {!folder && (
          <div className="field">
            <label htmlFor="export-name">Folder name</label>
            <input id="export-name" className="input" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} />
            <p className="meta">The videos arrive as one folder with this name.</p>
          </div>
        )}
        <div className="field">
          <span className="field-label">Include</span>
          {toggle("notes", "Notes")}
          {toggle("timestamps", "Timestamps")}
          {toggle("tags", "Tags", "adds your tags to their library")}
        </div>
        <p className="meta">
          {folder ? "Subfolders are included. " : ""}
          Favorites, watch progress, and videos in the Trash never are. You'll choose where to save {folderFileName(finalName)}.
        </p>
        {error && <p className="field-error">{error}</p>}
      </div>
    </Dialog>
  );
}

// ─── Import ──────────────────────────────────────────────────────────────────

function countVideos(f: FolderFileFolder): number {
  return f.videos.length + f.folders.reduce((n, c) => n + countVideos(c), 0);
}

function TreePreview({ folder, level = 0 }: { folder: FolderFileFolder; level?: number }) {
  return (
    <>
      <li style={{ paddingLeft: level * 16 }} data-top={level === 0 || undefined}>
        <span className="import-tree-name">{folder.name}</span>
        <span className="meta">{countVideos(folder)}</span>
      </li>
      {folder.folders.map((c, i) => (
        <TreePreview key={i} folder={c} level={level + 1} />
      ))}
    </>
  );
}

/** Import a Folder File: preview and choices, progress, then the summary with Undo Import. */
export function ImportDialog({
  file,
  onClose,
  onOpenFolder,
}: {
  file: FolderFile;
  onClose: () => void;
  onOpenFolder: (id: Id<"folders">) => void;
}) {
  const [importId, setImportId] = useState<Id<"imports"> | null>(null);
  return importId ? (
    <ImportSummaryDialog importId={importId} onClose={onClose} onOpenFolder={onOpenFolder} />
  ) : (
    <ImportPreviewDialog file={file} onClose={onClose} onImported={setImportId} />
  );
}

function ImportPreviewDialog({
  file,
  onClose,
  onImported,
}: {
  file: FolderFile;
  onClose: () => void;
  onImported: (id: Id<"imports">) => void;
}) {
  const folders = useQuery(api.folders.list);
  const stats = useMemo(() => folderFileStats(file), [file]);
  const youtubeIds = useMemo(() => folderFileYoutubeIds(file), [file]);
  const preview = useQuery(api.folderFiles.previewImport, { youtubeIds });
  const startImport = useMutation(api.folderFiles.startImport);
  const importVideos = useMutation(api.folderFiles.importVideos);
  const finishImport = useMutation(api.folderFiles.finishImport);
  const undoImport = useMutation(api.folderFiles.undoImport);
  const [destinationId, setDestinationId] = useState<Id<"folders"> | undefined>(undefined);
  const [mode, setMode] = useState<"merge" | "new">("merge");
  const [withTags, setWithTags] = useState(true);
  const [name, setName] = useState(file.folder.name);
  const nameCheck = checkFolderName(name);
  const finalName = nameCheck.ok ? nameCheck.name : file.folder.name;
  const [progress, setProgress] = useState<{ done: number; total: number } | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Only destinations where the tree fits within the depth limit.
  const fitting = (folders ?? []).filter((f) => canImportUnder(f.depth, stats.height));
  const destination = folders?.find((f) => f._id === destinationId);
  const clash = (folders ?? []).find(
    (f) => f.parentId === destination?._id && folderMatchKey(f.name) === folderMatchKey(finalName),
  );
  const busy = progress !== null;

  const submit = async () => {
    if (busy || !folders || !nameCheck.ok) return;
    const plan = planImport(file, { tags: stats.carries.tags && withTags, rootName: finalName });
    let id: Id<"imports"> | undefined;
    setError(null);
    setProgress({ done: 0, total: plan.videos.length });
    try {
      ({ importId: id } = await startImport({ destinationId, mode: clash ? mode : "new", skeleton: plan.skeleton }));
      let done = 0;
      for (const items of chunk(plan.videos, IMPORT_BATCH_SIZE)) {
        await importVideos({ importId: id, items });
        done += items.length;
        setProgress({ done, total: plan.videos.length });
      }
      await finishImport({ importId: id });
      onImported(id);
    } catch (err) {
      // Nothing is partly imported: take back whatever got in.
      if (id) await undoImport({ importId: id }).catch(() => {});
      setProgress(null);
      setError(`${errorMessage(err)} Nothing was imported.`);
    }
  };

  const carried = [stats.carries.notes && "notes", stats.carries.timestamps && "timestamps", stats.carries.tags && "tags"].filter(Boolean);
  const exported = file.exportedAt ? new Date(file.exportedAt) : null;

  return (
    <Dialog
      title="Import folder"
      onClose={busy ? () => {} : onClose}
      onSubmit={submit}
      actions={
        <>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose} disabled={busy}>
            Cancel
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={busy || !folders || !nameCheck.ok}>
            {progress ? `Importing ${progress.done} of ${progress.total}…` : "Import"}
          </button>
        </>
      }
    >
      <div className="stack">
        <div className="field">
          <label htmlFor="import-name">Folder name</label>
          <input
            id="import-name"
            className="input"
            value={name}
            maxLength={60}
            disabled={busy}
            onChange={(e) => setName(e.target.value)}
          />
          {!nameCheck.ok && <p className="field-error">{nameCheck.reason}</p>}
        </div>
        <ul className="import-tree">
          <TreePreview folder={{ ...file.folder, name: finalName }} />
        </ul>
        <p className="meta">
          {stats.videoCount === 1 ? "1 video" : `${stats.videoCount} videos`}
          {preview && preview.inLibrary > 0 && ` · ${preview.inLibrary} already in your library`}
          {preview && preview.inTrash > 0 && ` · ${preview.inTrash} in your Trash (restored)`}
          {carried.length > 0 && ` · includes their ${carried.join(", ")}`}
          {exported && !isNaN(exported.getTime()) && ` · exported ${exported.toLocaleDateString()}`}
        </p>
        <p className="meta">Videos you already have stay where they are and keep your notes.</p>
        {stats.carries.tags && (
          <label className="check-row">
            <input type="checkbox" checked={withTags} onChange={(e) => setWithTags(e.target.checked)} />
            <span>Import their tags</span>
          </label>
        )}
        <div className="field">
          <label htmlFor="import-destination">Put it in</label>
          <FolderSelect
            id="import-destination"
            folders={fitting}
            value={destinationId}
            onChange={setDestinationId}
            emptyLabel="Top level"
          />
          {fitting.length < (folders?.length ?? 0) && (
            <p className="meta">Folders where it would nest more than three levels deep aren't listed.</p>
          )}
        </div>
        {clash && !busy && (
          <div className="field">
            <span className="field-label">You already have “{clash.name}” there. Rename it above, or:</span>
            <label className="check-row">
              <input type="radio" name="import-mode" checked={mode === "merge"} onChange={() => setMode("merge")} />
              <span>
                Merge <span className="meta">· add the videos and subfolders to your folder</span>
              </span>
            </label>
            <label className="check-row">
              <input type="radio" name="import-mode" checked={mode === "new"} onChange={() => setMode("new")} />
              <span>
                Import as new <span className="meta">· “{finalName} (2)”</span>
              </span>
            </label>
          </div>
        )}
        {error && <p className="field-error">{error}</p>}
      </div>
    </Dialog>
  );
}

function ImportSummaryDialog({
  importId,
  onClose,
  onOpenFolder,
}: {
  importId: Id<"imports">;
  onClose: () => void;
  onOpenFolder: (id: Id<"folders">) => void;
}) {
  const summary = useQuery(api.folderFiles.importSummary, { importId });
  const folders = useQuery(api.folders.list) ?? [];
  const undoImport = useMutation(api.folderFiles.undoImport);
  const toast = useToast();
  const [showExisting, setShowExisting] = useState(false);
  const undoing = summary?.state === "undoing" || summary?.state === "undone";

  useEffect(() => {
    if (summary?.state === "undone") {
      toast("Import undone");
      onClose();
    }
  }, [summary?.state, toast, onClose]);

  const where = (id: Id<"folders"> | null) => (id && folders.some((f) => f._id === id) ? folderPath(folders, id).join(" › ") : "Inbox");
  const c = summary?.counts;

  return (
    <Dialog
      title={undoing ? "Undoing import…" : "Imported"}
      onClose={onClose}
      onSubmit={() => {
        if (!summary) return;
        onOpenFolder(summary.rootFolderId);
        onClose();
      }}
      actions={
        <>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            disabled={!summary || undoing}
            onClick={() => void undoImport({ importId })}
          >
            {undoing ? "Undoing…" : "Undo Import"}
          </button>
          <button type="button" className="btn btn-secondary btn-sm" onClick={onClose}>
            Done
          </button>
          <button type="submit" className="btn btn-primary btn-sm" disabled={!summary || undoing}>
            Open folder
          </button>
        </>
      }
    >
      {summary && c ? (
        <div className="stack">
          <p className="meta">Into {where(summary.rootFolderId)}</p>
          <ul className="import-counts">
            <li>
              <span>Added</span>
              <span>{c.added}</span>
            </li>
            <li>
              <button type="button" className="link-button" disabled={c.existing === 0} onClick={() => setShowExisting((s) => !s)}>
                Already in your library
              </button>
              <span>{c.existing}</span>
            </li>
            {showExisting &&
              summary.existing.map((v) => (
                <li key={v.videoId} className="import-existing">
                  <span>{v.title}</span>
                  <span className="meta">{where(v.folderId)}</span>
                </li>
              ))}
            {c.restored > 0 && (
              <li>
                <span>Restored from Trash</span>
                <span>{c.restored}</span>
              </li>
            )}
            {c.unavailable > 0 && (
              <li>
                <span>Unavailable on YouTube</span>
                <span>{c.unavailable}</span>
              </li>
            )}
            <li>
              <span>Timestamps added</span>
              <span>{summary.timestampsAdded}</span>
            </li>
          </ul>
          <p className="meta">Undo Import removes the new folders and videos. Videos you already had stay as they are.</p>
        </div>
      ) : (
        <p className="meta">Loading…</p>
      )}
    </Dialog>
  );
}

/** A file that couldn't be opened or was refused. */
export function ImportErrorDialog({ title, message, onClose }: { title: string; message: string; onClose: () => void }) {
  return (
    <Dialog
      title={title}
      onClose={onClose}
      onSubmit={onClose}
      actions={
        <button type="submit" className="btn btn-primary btn-sm">
          OK
        </button>
      }
    >
      <p>{message}</p>
    </Dialog>
  );
}
