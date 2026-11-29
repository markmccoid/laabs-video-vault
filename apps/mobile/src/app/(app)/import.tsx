import {
  canImportUnder,
  checkFolderName,
  chunk,
  folderFileStats,
  folderFileYoutubeIds,
  folderMatchKey,
  IMPORT_BATCH_SIZE,
  planImport,
  type FolderFile,
  type FolderFileFolder,
  type ParseResult,
} from "@lvv/core";
import { useMutation, useQuery } from "convex/react";
import { router, Stack, useLocalSearchParams } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useEffect, useMemo, useState } from "react";
import { ActivityIndicator, Alert, Pressable, StyleSheet, Text, TextInput, View } from "react-native";
import { FolderPicker, type PickerValue } from "@/components/FolderPicker";
import { FormDivider, FormGroup, InfoRow, ToggleRow } from "@/components/FormRows";
import { GroupLabel, InfoPill, PillButton, plural, Segmented, SheetHeader, SheetScroll } from "@/components/ui";
import { api, type Id } from "@/lib/api";
import { errorMessage } from "@/lib/errors";
import { readFolderFile } from "@/lib/folderFiles";
import { useFolders } from "@/lib/folders";
import { fonts, GUTTER, radius, type, useTheme } from "@/lib/theme";

type Phase =
  | { step: "preview" }
  | { step: "importing"; done: number; total: number }
  | { step: "summary"; importId: Id<"imports"> };

/** Import a Folder File (`uri`): preview, progress, then the summary with Undo Import. */
export default function ImportSheet() {
  const { uri } = useLocalSearchParams<{ uri: string }>();
  const [parsed, setParsed] = useState<ParseResult | null>(null);

  useEffect(() => {
    let live = true;
    readFolderFile(uri)
      .then((r) => live && setParsed(r))
      .catch((err: unknown) => live && setParsed({ ok: false, reason: errorMessage(err) }));
    return () => {
      live = false;
    };
  }, [uri]);

  if (!parsed) return <ActivityIndicator style={{ marginTop: 60 }} />;
  if (!parsed.ok) return <ImportRefused reason={parsed.reason} />;
  return <ImportFlow file={parsed.file} />;
}

function ImportRefused({ reason }: { reason: string }) {
  const theme = useTheme();
  return (
    <SheetScroll header={<SheetHeader title="Can't import" onClose={() => router.back()} />} contentStyle={styles.content}>
      <View style={styles.refused}>
        <SymbolView name="exclamationmark.triangle" size={34} tintColor={theme.danger} />
        <Text style={[type.body, { color: theme.text, textAlign: "center" }]}>{reason}</Text>
        <Text style={[type.meta, { color: theme.muted, textAlign: "center" }]}>Nothing was imported.</Text>
      </View>
    </SheetScroll>
  );
}

function ImportFlow({ file }: { file: FolderFile }) {
  const [phase, setPhase] = useState<Phase>({ step: "preview" });
  return (
    <>
      {/* Don't let a swipe close the sheet halfway through. */}
      <Stack.Screen options={{ gestureEnabled: phase.step !== "importing" }} />
      {phase.step === "summary" ? (
        <ImportSummary importId={phase.importId} />
      ) : (
        <ImportPreview file={file} phase={phase} setPhase={setPhase} />
      )}
    </>
  );
}

function ImportPreview({ file, phase, setPhase }: { file: FolderFile; phase: Phase; setPhase: (p: Phase) => void }) {
  const theme = useTheme();
  const data = useFolders();
  const stats = useMemo(() => folderFileStats(file), [file]);
  const youtubeIds = useMemo(() => folderFileYoutubeIds(file), [file]);
  const preview = useQuery(api.folderFiles.previewImport, { youtubeIds });
  const startImport = useMutation(api.folderFiles.startImport);
  const importVideos = useMutation(api.folderFiles.importVideos);
  const finishImport = useMutation(api.folderFiles.finishImport);
  const undoImport = useMutation(api.folderFiles.undoImport);

  const [destination, setDestination] = useState<PickerValue>("root");
  const [mode, setMode] = useState<"merge" | "new">("merge");
  const [withTags, setWithTags] = useState(true);
  const [name, setName] = useState(file.folder.name);
  const nameCheck = checkFolderName(name);
  const finalName = nameCheck.ok ? nameCheck.name : file.folder.name;

  const folders = data.folders;
  const destinationFolder = destination === "root" ? undefined : data.byId.get(destination);
  const fits = canImportUnder(destinationFolder?.depth, stats.height);
  const clash = (folders ?? []).find(
    (f) => f.parentId === destinationFolder?._id && folderMatchKey(f.name) === folderMatchKey(finalName),
  );
  const importing = phase.step === "importing";

  const run = async () => {
    const plan = planImport(file, { tags: stats.carries.tags && withTags, rootName: finalName });
    let importId: Id<"imports"> | undefined;
    setPhase({ step: "importing", done: 0, total: plan.videos.length });
    try {
      ({ importId } = await startImport({
        destinationId: destinationFolder?._id,
        mode: clash ? mode : "new",
        skeleton: plan.skeleton,
      }));
      let done = 0;
      for (const items of chunk(plan.videos, IMPORT_BATCH_SIZE)) {
        await importVideos({ importId, items });
        done += items.length;
        setPhase({ step: "importing", done, total: plan.videos.length });
      }
      await finishImport({ importId });
      setPhase({ step: "summary", importId });
    } catch (err) {
      // Nothing is partly imported: take back whatever got in.
      if (importId) await undoImport({ importId }).catch(() => {});
      setPhase({ step: "preview" });
      Alert.alert("Couldn't import", `${errorMessage(err)}\n\nNothing was imported.`);
    }
  };

  const carried = [stats.carries.notes && "notes", stats.carries.timestamps && "timestamps", stats.carries.tags && "tags"].filter(
    Boolean,
  ) as string[];
  const exported = file.exportedAt ? new Date(file.exportedAt) : null;

  return (
    <SheetScroll
      header={
        <SheetHeader
          title="Import folder"
          subtitle={exported && !isNaN(exported.getTime()) ? `Exported ${exported.toLocaleDateString()}` : undefined}
          onClose={() => router.back()}
          action={{
            label: importing ? "Importing…" : "Import",
            onPress: () => void run(),
            disabled: importing || !fits || !folders || !nameCheck.ok,
          }}
        />
      }
      contentStyle={styles.content}
    >
      {importing && (
        <View style={[styles.progress, { backgroundColor: theme.accentSoft }]}>
          <ActivityIndicator color={theme.accent} />
          <Text style={[type.label, { color: theme.text }]}>
            {`Importing ${phase.done.toLocaleString()} of ${plural(phase.total, "video")}…`}
          </Text>
        </View>
      )}

      <GroupLabel>Folder name</GroupLabel>
      <TextInput
        value={name}
        onChangeText={setName}
        editable={!importing}
        placeholder={file.folder.name}
        placeholderTextColor={theme.muted}
        accessibilityLabel="Folder name"
        returnKeyType="done"
        maxLength={60}
        style={[styles.name, { borderColor: theme.accentRing, color: theme.text, backgroundColor: theme.bg }]}
      />
      {!nameCheck.ok && <Text style={[type.meta, styles.note, { color: theme.danger }]}>{nameCheck.reason}</Text>}

      <View style={[styles.treeCard, { backgroundColor: theme.surface }]}>
        <FolderTreePreview folder={{ ...file.folder, name: finalName }} level={0} />
      </View>

      <FormGroup>
        <InfoRow icon="play.rectangle" label="Videos" value={stats.videoCount.toLocaleString()} />
        <FormDivider />
        <InfoRow
          icon="checkmark.circle"
          label="Already in your library"
          value={preview ? preview.inLibrary.toLocaleString() : "…"}
        />
        {!!preview?.inTrash && (
          <>
            <FormDivider />
            <InfoRow icon="trash" label="In your Trash (restored)" value={preview.inTrash.toLocaleString()} />
          </>
        )}
        {stats.carries.tags && (
          <>
            <FormDivider />
            <ToggleRow icon="tag" label="Import their tags" value={withTags} onChange={setWithTags} />
          </>
        )}
      </FormGroup>
      <Text style={[type.meta, styles.note, { color: theme.muted }]}>
        {(carried.length ? `Includes their ${listWords(carried)}. ` : "") +
          "Videos you already have stay where they are and keep your notes."}
      </Text>

      <GroupLabel>Put it in</GroupLabel>
      {folders ? (
        <FolderPicker
          data={data}
          value={destination}
          onChange={setDestination}
          rootLabel="Top level"
          rootIcon="square.stack.3d.up"
          isDisabled={(id) => !canImportUnder(data.byId.get(id)?.depth, stats.height)}
          allowCreate={false}
        />
      ) : (
        <ActivityIndicator />
      )}
      {!fits && (
        <InfoPill icon="exclamationmark.triangle" style={styles.below}>
          Too deep: folders nest up to three levels. Pick a higher spot.
        </InfoPill>
      )}

      {clash && fits && !importing && (
        <View style={styles.below}>
          <Text style={[type.label, { color: theme.text, marginBottom: 10 }]}>
            {`You already have “${clash.name}” here. Rename it above, or:`}
          </Text>
          <Segmented<"merge" | "new">
            value={mode}
            onChange={setMode}
            options={[
              { value: "merge", label: "Merge" },
              { value: "new", label: "Import as new" },
            ]}
          />
          <Text style={[type.meta, { color: theme.muted, marginTop: 8 }]}>
            {mode === "merge"
              ? "Adds the videos and subfolders to your folder. Nothing of yours is removed or changed."
              : `Creates a separate “${finalName} (2)”.`}
          </Text>
        </View>
      )}
    </SheetScroll>
  );
}

function listWords(words: string[]): string {
  if (words.length <= 1) return words.join("");
  return `${words.slice(0, -1).join(", ")} and ${words[words.length - 1]}`;
}

function countVideos(f: FolderFileFolder): number {
  return f.videos.length + f.folders.reduce((n, c) => n + countVideos(c), 0);
}

function FolderTreePreview({ folder, level }: { folder: FolderFileFolder; level: number }) {
  const theme = useTheme();
  return (
    <View>
      <View style={[styles.treeRow, { paddingLeft: level * 20 }]}>
        <SymbolView name="folder.fill" size={level === 0 ? 20 : 16} tintColor={theme.accent} />
        <Text style={[level === 0 ? type.section : type.label, { color: theme.text, flex: 1 }]} numberOfLines={1}>
          {folder.name}
        </Text>
        <Text style={[type.meta, { color: theme.muted }]}>{countVideos(folder).toLocaleString()}</Text>
      </View>
      {folder.folders.map((c, i) => (
        <FolderTreePreview key={i} folder={c} level={level + 1} />
      ))}
    </View>
  );
}

function ImportSummary({ importId }: { importId: Id<"imports"> }) {
  const theme = useTheme();
  const data = useFolders();
  const summary = useQuery(api.folderFiles.importSummary, { importId });
  const undoImport = useMutation(api.folderFiles.undoImport);
  const [showExisting, setShowExisting] = useState(false);

  // Close once Undo has finished.
  useEffect(() => {
    if (summary?.state === "undone") router.back();
  }, [summary?.state]);

  if (!summary) return <ActivityIndicator style={{ marginTop: 60 }} />;
  const undoing = summary.state === "undoing" || summary.state === "undone";
  const { counts } = summary;

  const openFolder = () => {
    router.back();
    router.push(`/folder/${summary.rootFolderId}`);
  };

  return (
    <SheetScroll
      header={
        <SheetHeader
          title={undoing ? "Undoing import…" : "Imported"}
          subtitle={data.byId.get(summary.rootFolderId) ? `Into ${data.pathFor(summary.rootFolderId)}` : undefined}
          onClose={() => router.back()}
          action={{ label: "Open", onPress: openFolder, disabled: undoing }}
        />
      }
      contentStyle={styles.content}
    >
      <FormGroup>
        <InfoRow icon="plus.circle" label="Added" value={counts.added.toLocaleString()} />
        <FormDivider />
        <Pressable
          onPress={() => setShowExisting((s) => !s)}
          disabled={counts.existing === 0}
          accessibilityRole="button"
          accessibilityHint="Shows where each one is"
        >
          <InfoRow icon="checkmark.circle" label="Already in your library" value={counts.existing.toLocaleString()} />
        </Pressable>
        {showExisting &&
          summary.existing.map((v) => (
            <View key={v.videoId} style={styles.existing}>
              <Text style={[type.label, { color: theme.text }]} numberOfLines={1}>
                {v.title}
              </Text>
              <Text style={[type.meta, { color: theme.muted }]}>{data.pathFor(v.folderId ?? undefined)}</Text>
            </View>
          ))}
        {counts.restored > 0 && (
          <>
            <FormDivider />
            <InfoRow icon="arrow.uturn.backward" label="Restored from Trash" value={counts.restored.toLocaleString()} />
          </>
        )}
        {counts.unavailable > 0 && (
          <>
            <FormDivider />
            <InfoRow icon="exclamationmark.triangle" label="Unavailable on YouTube" value={counts.unavailable.toLocaleString()} />
          </>
        )}
        <FormDivider />
        <InfoRow icon="bookmark" label="Timestamps added" value={summary.timestampsAdded.toLocaleString()} />
      </FormGroup>

      <View style={styles.undo}>
        <PillButton
          label={undoing ? "Undoing…" : "Undo Import"}
          icon="arrow.uturn.backward"
          variant="surface"
          disabled={undoing}
          onPress={() => void undoImport({ importId }).catch((err: unknown) => Alert.alert("Couldn't undo", errorMessage(err)))}
        />
        <Text style={[type.meta, { color: theme.muted, textAlign: "center" }]}>
          Removes the new folders and videos. Videos you already had stay as they are.
        </Text>
      </View>
    </SheetScroll>
  );
}

const styles = StyleSheet.create({
  content: { paddingTop: 4, paddingBottom: 40 },
  refused: { alignItems: "center", gap: 12, paddingHorizontal: GUTTER + 12, paddingTop: 30 },
  progress: {
    flexDirection: "row",
    alignItems: "center",
    gap: 10,
    marginHorizontal: GUTTER,
    marginBottom: 14,
    padding: 14,
    borderRadius: radius.pill,
  },
  treeCard: { marginHorizontal: GUTTER, marginTop: 14, marginBottom: 14, padding: 16, borderRadius: 26, gap: 4 },
  name: {
    marginHorizontal: GUTTER,
    height: 54,
    borderRadius: radius.pill,
    borderWidth: 2,
    paddingHorizontal: 20,
    fontFamily: fonts.semibold,
    fontSize: 17,
  },
  treeRow: { flexDirection: "row", alignItems: "center", gap: 10, minHeight: 32 },
  note: { marginHorizontal: GUTTER + 4, marginTop: 8 },
  below: { marginHorizontal: GUTTER, marginTop: 14 },
  existing: { paddingHorizontal: 46, paddingBottom: 10, gap: 2 },
  undo: { alignItems: "center", gap: 10, marginTop: 24, paddingHorizontal: GUTTER + 12 },
});
