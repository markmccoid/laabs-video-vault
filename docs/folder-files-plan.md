# Folder Files: export and import (Phase 7)

Sharing folders between users as `.vfolder` files. Terms (**Folder File**, **Export**, **Import**, **Merge**, **Timestamp**) are defined in `CONTEXT.md`. Why it's a file and not a share link: `docs/adr/0004`.

## Decisions

### Purpose and scope
- Folder Files exist to share videos with **other people** (family). They aren't a backup. Full library backup stays in Extras.
- The **iOS** and **Mac** apps both export and import, and both register the `.vfolder` file type. The Browser Extension does neither.
- No share link. The file travels through the system share sheet (AirDrop, Messages, Mail, Files), or on the Mac it's saved to disk.

### What can be exported
- **A folder**, including all of its subfolders.
- **A selection** of videos from multi-select (a single video is a selection of one). A selection becomes one folder on import. The sender names it, defaulting to "Shared videos".
- Trashed videos are never exported.
- Limit: **1,000 videos** per file. Export refuses to build a bigger file, and import refuses one.

### What's in the file
- Always: the folder tree (name, color, icon) and each video's YouTube ID, title, channel, duration, and Shorts flag. Titles come along so the preview works before anything is fetched, and so a video that's since gone private still shows its name.
- Three toggles on the export sheet, remembered per device:
  - **Notes**: on by default.
  - **Timestamps**: on by default. User Timestamps only; chapters come from YouTube and are rebuilt on import.
  - **Tags**: off by default. The built-in `short` tag is never exported (Shorts get it automatically).
- Never: Favorite, Watch Progress, Trash, chapters, cached thumbnails, video descriptions (re-fetched from YouTube), and any sender identity (name or email).
- Default file name: `<Folder name>.vfolder`.

### Format and versioning
- The file is JSON with its **own format version**, separate from the app version. App releases that don't change the file's shape keep the same format version.
- Every app reads every **older** format version, upgrading it on read. A file with a **newer** version is refused with "Update LAABS Video Vault to open this file."
- A file is untrusted input. It's validated in full: format version, YouTube ID format, folder name rules, length caps on notes and Timestamp descriptions, Timestamps per video, folder count and depth, and the 1,000-video limit. A file that fails is **refused whole**, with a reason; nothing is partly imported. Parsing and validation live in `packages/core` (vitest), and the backend checks each piece again as it arrives.
- If the same YouTube video appears more than once in a file, the first one wins (a video lives in one folder).

### Import preview
Opening a `.vfolder` file (from Files, Mail, Messages, AirDrop, a Mac double-click, File ▸ Import…, or a file dropped on the Mac window) shows one preview:
- the folder name and its subfolder tree
- the video count, and which extras the file carries
- "N already in your library"
- the top folder's **name**, which the recipient can change (same name rules as any folder; the clash check below uses the new name)
- a **destination** picker: top level by default. It only offers folders where the incoming tree fits within the 3-level depth limit.
- when a folder with the same name (ignoring case and surrounding spaces) already exists at the destination: **Merge**, **Import as new** ("Name (2)"), or **Cancel**
- a toggle to import **without tags**, shown only when the file carries tags. Notes and Timestamps the file carries are always imported.

If the user is signed out, the app shows sign-in, then goes on to the preview.

### Import rules
- An import only ever **adds**. It never removes, moves, or overwrites anything the user already has.
- **Merge** recurses: same-name subfolders merge too. The merged result must still fit the depth limit.
- A video **already in the library** (not in Trash) stays in its folder. It keeps its own notes, and takes the incoming ones only if it has none. Incoming Timestamps are added, skipping any at the same second as an existing one. Incoming tags are added.
- A video **in Trash** is restored into the imported folder, with the same notes, Timestamp, and tag rules.
- A **new** video uses the file's title, channel, and thumbnail right away. It then gets the normal YouTube metadata refresh. One that's now private or deleted is still imported, keeps the file's details, and is marked unavailable.
- Imported videos are **not** in Just Added (import isn't Capture), including ones restored from Trash.
- Imported tags match existing tags ignoring case. Missing ones are created.

### Import summary
After an import:
- added
- already in your library (tap to see where each one is)
- restored from Trash
- unavailable on YouTube (fills in as metadata arrives)
- Timestamps added

**Undo Import** is on the summary until the user leaves it. It deletes the folders the import created, Trashes the videos it added, and sends videos it restored back to Trash, in their old folders. Timestamps, notes, and tags it added to videos the user already had stay.

### Where it lives
- **iOS Export**: "Export Folder…" in a folder's ⋯ menu, and "Export…" in the multi-select toolbar. Both open the export sheet, then the system share sheet.
- **iOS Import**: opening a `.vfolder` file, and **Import Folder File…** in Settings (a file picker). Settings doesn't get a whole-library export.
- **Mac Export**: "Export Folder…" in a folder's context menu, and "Export…" for a multi-selection. Both open an export dialog, then a save dialog.
- **Mac Import**: double-clicking a `.vfolder` file, File ▸ Import…, or dropping a file on the window.

## How it's built

### File format v1
```jsonc
{
  "format": "laabs-video-vault/folder",
  "version": 1,
  "exportedAt": "2026-11-25T18:00:00.000Z",
  "includes": { "notes": true, "timestamps": true, "tags": false },
  "folder": {
    "name": "Woodworking",
    "color": "#c0803a",          // optional
    "icon": "hammer",            // optional
    "videos": [
      {
        "youtubeId": "dQw4w9WgXcQ",
        "title": "…", "channelTitle": "…", "durationSec": 212, "isShort": false,
        "notes": "…",                                   // only when includes.notes
        "timestamps": [{ "seconds": 42, "label": "…" }], // only when includes.timestamps
        "tags": ["jigs"]                                 // only when includes.tags
      }
    ],
    "folders": [ /* the same shape, nested */ ]
  }
}
```

### Shared logic (`packages/core/src/folderFiles.ts`)
`buildFolderFile`, `serializeFolderFile`, `parseFolderFile` (validate, dedupe, upgrade older versions), `folderFileName`, `folderFileStats` (video count, tree height, extras), `folderMatchKey` (the name comparison Merge uses), `canImportUnder` (the depth check), and the limits.

### Backend (`packages/backend/convex/folderFiles.ts`)
- `exportFolder` / `exportVideos`: queries returning everything a file needs, read once (not subscribed).
- `previewImport`: how many of the file's videos are already in the library, and the name clash at a destination.
- `startImport`: creates or merges the folder tree, and records an `imports` row listing the folders it created.
- `importVideos`: adds videos in batches (the app sends 50 at a time, so one big file never hits Convex's per-mutation limits). Each video gets an `importItems` row (`added` / `restored` / `existing`, plus the old folder of a restored video).
- `finishImport`, `importSummary` (live, so the unavailable count fills in), `undoImport` (batched through the scheduler).
- New videos are inserted without `addedAt`, so they aren't in Just Added. Their metadata fetches are staggered.
- Account deletion also purges `imports` and `importItems`.

### Apps
- iOS: `expo-file-system` (reading, writing, and its Files picker) and `expo-sharing`. The `.vfolder` type is declared in `app.json` (`CFBundleDocumentTypes` + `UTExportedTypeDeclarations`). Incoming file URLs are routed to an `import` screen, and `export` is a sheet screen.
- Mac: Tauri file association for `.vfolder` (`tauri.conf.json`), Rust commands to read a `.vfolder` and save one through a save panel (`tauri-plugin-dialog`), Finder opens queued until the page is ready, File ▸ Import Folder File… (⇧⌘I), a window drop target, and export and import dialogs.
