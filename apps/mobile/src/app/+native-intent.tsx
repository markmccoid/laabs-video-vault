import { isFolderFileUrl, setPendingImport } from "@/lib/folderFiles";

/**
 * A `.vfolder` file opened from Files, Mail, or AirDrop arrives as a file://
 * URL. It isn't a route: hand it to the app (which shows sign-in first if
 * needed) and stay where we are.
 */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }) {
  try {
    if (isFolderFileUrl(path)) {
      setPendingImport(path);
      return initial ? "/" : null;
    }
  } catch {
    // Fall through to normal handling.
  }
  return path;
}
