import { DEFAULT_SELECTION_FOLDER_NAME, folderFileName, type FolderFileIncludes } from "@lvv/core";
import { useAction } from "convex/react";
import { router, useLocalSearchParams } from "expo-router";
import { useState } from "react";
import { Alert, StyleSheet, Text, TextInput } from "react-native";
import { FormDivider, FormGroup, ToggleRow } from "@/components/FormRows";
import { GroupLabel, plural, SheetHeader, SheetScroll } from "@/components/ui";
import { api, type Id } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { shareFolderFile } from "@/lib/folderFiles";
import { useFolders } from "@/lib/folders";
import { usePreferences } from "@/lib/preferences";
import { decodeIds } from "@/lib/selection";
import { fonts, GUTTER, radius, type, useTheme } from "@/lib/theme";

/**
 * Export a folder (`folderId`, with its subfolders) or a selection
 * (`videoIds`) as a Folder File, then open the share sheet.
 */
export default function ExportSheet() {
  const theme = useTheme();
  const params = useLocalSearchParams<{ folderId?: Id<"folders">; videoIds?: string }>();
  const videoIds = decodeIds<Id<"videos">>(params.videoIds);
  const data = useFolders();
  const prefs = usePreferences();
  const exportFolder = useAction(api.folderFiles.exportFolder);
  const exportVideos = useAction(api.folderFiles.exportVideos);
  const [name, setName] = useState(DEFAULT_SELECTION_FOLDER_NAME);
  const [busy, setBusy] = useState(false);

  const folder = params.folderId ? data.byId.get(params.folderId) : undefined;
  const includes = prefs.exportIncludes;
  const set = (patch: Partial<FolderFileIncludes>) => prefs.setExportIncludes({ ...includes, ...patch });

  const fileName = folderFileName(folder ? folder.name : name.trim() || DEFAULT_SELECTION_FOLDER_NAME);
  const subtitle = folder
    ? `“${folder.name}”${data.childCount(folder._id) ? " and its subfolders" : ""} · ${plural(data.count(folder._id), "video")}`
    : plural(videoIds.length, "video");

  const run = async () => {
    setBusy(true);
    try {
      const result = params.folderId
        ? await exportFolder({ folderId: params.folderId, includes })
        : await exportVideos({ videoIds, name: name.trim() || DEFAULT_SELECTION_FOLDER_NAME, includes });
      if (!result.ok) {
        setBusy(false);
        Alert.alert("Couldn't export", result.reason);
        return;
      }
      // Close this sheet first: the share sheet can open the file right back
      // in this app, and the import preview must land on a clean stack.
      router.back();
      await new Promise((resolve) => setTimeout(resolve, 450));
      await shareFolderFile(result.file);
    } catch (err) {
      setBusy(false);
      Alert.alert("Couldn't export", errorMessage(err));
    }
  };

  return (
    <SheetScroll
      header={
        <SheetHeader
          title={folder ? "Export folder" : "Export videos"}
          subtitle={subtitle}
          onClose={() => router.back()}
          action={{ label: busy ? "Exporting…" : "Export", onPress: () => void run(), disabled: busy || (!folder && !videoIds.length) }}
        />
      }
      contentStyle={styles.content}
    >
      {!folder && (
        <>
          <GroupLabel>Folder name</GroupLabel>
          <TextInput
            value={name}
            onChangeText={setName}
            placeholder={DEFAULT_SELECTION_FOLDER_NAME}
            placeholderTextColor={theme.muted}
            accessibilityLabel="Folder name"
            returnKeyType="done"
            maxLength={60}
            style={[styles.name, { borderColor: theme.accentRing, color: theme.text, backgroundColor: theme.bg }]}
          />
          <Text style={[type.meta, styles.note, { color: theme.muted }]}>
            The videos arrive as one folder with this name.
          </Text>
        </>
      )}

      <GroupLabel>Include</GroupLabel>
      <FormGroup>
        <ToggleRow icon="note.text" label="Notes" value={includes.notes} onChange={(notes) => set({ notes })} />
        <FormDivider />
        <ToggleRow
          icon="bookmark"
          label="Timestamps"
          value={includes.timestamps}
          onChange={(timestamps) => set({ timestamps })}
        />
        <FormDivider />
        <ToggleRow
          icon="tag"
          label="Tags"
          detail="Adds your tags to their library"
          value={includes.tags}
          onChange={(tags) => set({ tags })}
        />
      </FormGroup>
      <Text style={[type.meta, styles.note, { color: theme.muted }]}>
        {`Saves ${fileName} to share by AirDrop, Messages, Mail, or Files. Favorites, watch progress, and videos in the Trash are never included.`}
      </Text>
    </SheetScroll>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 4, paddingBottom: 40 },
  name: {
    marginHorizontal: GUTTER,
    height: 54,
    borderRadius: radius.pill,
    borderWidth: 2,
    paddingHorizontal: 20,
    fontFamily: fonts.semibold,
    fontSize: 17,
  },
  note: { marginHorizontal: GUTTER + 4, marginTop: 8 },
});
