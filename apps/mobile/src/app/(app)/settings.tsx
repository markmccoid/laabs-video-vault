import { useAuthActions } from "@convex-dev/auth/react";
import { Host, Toggle } from "@expo/ui/swift-ui";
import { labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { useMutation, useQuery } from "convex/react";
import Constants from "expo-constants";
import { router } from "expo-router";
import { SymbolView } from "expo-symbols";
import { useState, type ReactNode } from "react";
import { Alert, Pressable, ScrollView, StyleSheet, Text, View } from "react-native";
import { JUMP_SECONDS, RateMenu } from "@/components/PlayerControls";
import { countLabel, GroupLabel, plural, Segmented, type SymbolName } from "@/components/ui";
import { api } from "@/lib/api";
import { useFolders } from "@/lib/folders";
import { useJustAdded } from "@/lib/justAdded";
import { usePreferences, type LibraryLayout, type RatePicker, type ThemePreference } from "@/lib/preferences";
import { pickFolderFile } from "@/lib/folderFiles";
import { useShareSignOut } from "@/lib/shareBridge";
import { GUTTER, type, useTheme } from "@/lib/theme";
import { progressStore, signOutProgress } from "@/lib/watchProgress";

/** Settings (2j). */
export default function Settings() {
  const theme = useTheme();
  const prefs = usePreferences();
  const data = useFolders();
  const inbox = useQuery(api.videos.listByFolder, {});
  const trash = useQuery(api.videos.listTrash);
  const justAdded = useJustAdded();
  const signOut = useSignOut();
  const deleteAccount = useDeleteAccount();

  const filed = data.tree.reduce((sum, f) => sum + data.count(f._id), 0);
  const total = filed + (inbox?.length ?? 0);
  const appName = Constants.expoConfig?.name ?? "LAABS Video Vault";
  const version = Constants.expoConfig?.version ?? "1.0";

  return (
    <ScrollView contentInsetAdjustmentBehavior="automatic" contentContainerStyle={{ paddingBottom: 48 }}>
      <GroupLabel>Appearance</GroupLabel>
      <Group>
        <View style={styles.control}>
          <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>Theme</Text>
          <Segmented<ThemePreference>
            value={prefs.theme}
            onChange={prefs.setTheme}
            options={[
              { value: "system", label: "System" },
              { value: "light", label: "Light" },
              { value: "dark", label: "Dark" },
            ]}
          />
        </View>
        <Divider />
        <View style={styles.control}>
          <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>Library layout</Text>
          <Segmented<LibraryLayout>
            value={prefs.libraryLayout === "tree" ? "tree" : "grid"}
            onChange={prefs.setLibraryLayout}
            options={[
              { value: "grid", label: "Grid" },
              { value: "tree", label: "Tree" },
            ]}
          />
        </View>
      </Group>

      <GroupLabel>Player</GroupLabel>
      <Group>
        <View style={styles.row}>
          <SymbolView name="play.rectangle" size={18} tintColor={theme.accent} />
          <Text style={[type.label, { color: theme.text, flex: 1, fontSize: 15 }]}>YouTube controls</Text>
          <Host matchContents colorScheme={theme.scheme}>
            <Toggle
              label="YouTube controls"
              isOn={prefs.youtubeControls}
              onIsOnChange={prefs.setYoutubeControls}
              modifiers={[labelsHidden(), tint(theme.accent)]}
            />
          </Host>
        </View>
        <Divider />
        <View style={[styles.row, styles.menuRow]}>
          <SymbolView name="gauge.with.dots.needle.50percent" size={18} tintColor={theme.accent} />
          <Text style={[type.label, { color: theme.text, flex: 1, fontSize: 15 }]}>Default speed</Text>
          <RateMenu rate={prefs.defaultRate} onChange={prefs.setDefaultRate} variant="plain" />
        </View>
        <Divider />
        <View style={styles.control}>
          <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>Speed picker</Text>
          <Segmented<RatePicker>
            value={prefs.ratePicker}
            onChange={prefs.setRatePicker}
            options={[
              { value: "menu", label: "Menu" },
              { value: "well", label: "Gravity well" },
            ]}
          />
        </View>
        <Divider />
        <JumpControl label="Skip back" value={prefs.jumpBack} onChange={prefs.setJumpBack} />
        <Divider />
        <JumpControl label="Skip forward" value={prefs.jumpForward} onChange={prefs.setJumpForward} />
      </Group>
      <Text style={[type.meta, styles.note, { color: theme.muted }]}>
        Every video starts at the default speed. Speed picker sets what the player's speed button opens. Play, speed, captions, and Open in YouTube are always below the video. YouTube controls on also shows YouTube's own controls over the video, with its settings for caption language and quality.
      </Text>

      <GroupLabel>Library</GroupLabel>
      <Group>
        <Row icon="clock" label="Just added" detail={justAdded ? countLabel(justAdded.length) : undefined} onPress={() => router.push("/just-added")} />
        <Divider />
        <Row icon="trash" label="Trash" detail={trash ? countLabel(trash.length) : undefined} onPress={() => router.push("/trash")} />
      </Group>

      <GroupLabel>Share folders</GroupLabel>
      <Group>
        <Row icon="square.and.arrow.down" label="Import folder file" detail="From Files" onPress={() => void importFromFiles()} />
      </Group>
      <Text style={[type.meta, styles.note, { color: theme.muted }]}>
        To share a folder, open it and choose Export folder from the … menu, or select videos and tap Export. You get a .vfolder file to send by AirDrop, Messages, or Mail.
      </Text>

      <GroupLabel>Adding videos</GroupLabel>
      <Group>
        <View style={styles.explainer}>
          <View style={[styles.iconBadge, { backgroundColor: theme.accentSoft }]}>
            <SymbolView name="square.and.arrow.up" size={18} tintColor={theme.accent} />
          </View>
          <View style={{ flex: 1, gap: 2 }}>
            <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>Save from YouTube</Text>
            <Text style={[type.meta, { color: theme.muted }]}>
              In YouTube, tap Share, then {appName}. Pick a folder and it's saved without leaving the app.
            </Text>
          </View>
        </View>
      </Group>

      <GroupLabel>Account</GroupLabel>
      <Group>
        <Row icon="rectangle.portrait.and.arrow.right" label="Sign out" destructive onPress={() => void signOut()} chevron={false} />
        <Divider />
        <Row
          icon="person.crop.circle.badge.xmark"
          label={deleteAccount.busy ? "Deleting account…" : "Delete account"}
          destructive
          onPress={deleteAccount.busy ? undefined : deleteAccount.start}
          chevron={false}
        />
      </Group>
      <Text style={[type.meta, styles.note, { color: theme.muted }]}>
        Deleting your account permanently removes it and your whole library from every device.
      </Text>

      <Text style={[type.meta, styles.footer, { color: theme.muted }]}>
        {appName} {version} · {plural(total, "video")} in {plural(data.folders?.length ?? 0, "folder")}
      </Text>
    </ScrollView>
  );
}

async function importFromFiles() {
  try {
    const uri = await pickFolderFile();
    if (uri) router.push({ pathname: "/import", params: { uri } });
  } catch {
    Alert.alert("Couldn't open Files", "Try again, or open the .vfolder file from the Files app.");
  }
}

function Group({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.group, { backgroundColor: theme.surface }]}>{children}</View>;
}

function JumpControl({ label, value, onChange }: { label: string; value: number; onChange: (seconds: number) => void }) {
  const theme = useTheme();
  return (
    <View style={styles.control}>
      <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>{label}</Text>
      <Segmented<string>
        value={String(value)}
        onChange={(v) => onChange(Number(v))}
        options={JUMP_SECONDS.map((s) => ({ value: String(s), label: `${s}s` }))}
      />
    </View>
  );
}

function Divider() {
  const theme = useTheme();
  return <View style={[styles.divider, { backgroundColor: theme.divider }]} />;
}

function Row({
  icon,
  label,
  detail,
  onPress,
  destructive,
  chevron = true,
}: {
  icon: SymbolName;
  label: string;
  detail?: string;
  onPress?: () => void;
  destructive?: boolean;
  chevron?: boolean;
}) {
  const theme = useTheme();
  const color = destructive ? theme.danger : theme.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={!onPress}
      accessibilityRole="button"
      accessibilityState={{ disabled: !onPress }}
      style={({ pressed }) => [styles.row, { opacity: !onPress ? 0.5 : pressed ? 0.6 : 1 }]}
    >
      <SymbolView name={icon} size={18} tintColor={destructive ? theme.danger : theme.accent} />
      <Text style={[type.label, { color, flex: 1, fontSize: 15 }]}>{label}</Text>
      {!!detail && <Text style={[type.meta, { color: theme.muted }]}>{detail}</Text>}
      {chevron && onPress && <SymbolView name="chevron.right" size={12} weight="bold" tintColor={theme.muted} />}
    </Pressable>
  );
}

/** Sign out, first sending (or, after a warning, discarding) the Share Queue. */
function useSignOut() {
  const { signOut } = useAuthActions();
  const share = useShareSignOut();
  return async () => {
    const pending = await share.pendingAfterSend();
    if (pending > 0) {
      const ok = await new Promise<boolean>((resolve) =>
        Alert.alert(
          "Shared videos not added yet",
          `${pending} video${pending === 1 ? "" : "s"} you shared couldn't be added (are you offline?). Signing out discards ${pending === 1 ? "it" : "them"}.`,
          [
            { text: "Cancel", style: "cancel", onPress: () => resolve(false) },
            { text: "Sign Out", style: "destructive", onPress: () => resolve(true) },
          ],
        ),
      );
      if (!ok) return;
    }
    await share.teardown();
    await signOutProgress();
    await signOut();
  };
}

/**
 * Permanently delete the account and library (users.deleteAccount), after a
 * confirmation. Then drop the share token and Share Queue and sign out locally;
 * the server has already ended every session.
 */
function useDeleteAccount() {
  const deleteAccount = useMutation(api.users.deleteAccount);
  const { signOut } = useAuthActions();
  const share = useShareSignOut();
  const [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true);
    try {
      await deleteAccount();
    } catch {
      setBusy(false);
      Alert.alert("Couldn't delete your account", "Check your connection and try again.");
      return;
    }
    await share.teardown().catch(() => {});
    progressStore.clear();
    await signOut();
  };

  const start = () =>
    Alert.alert(
      "Delete your account?",
      "This permanently deletes your account and your whole library: every video, folder, tag, note, and timestamp, on all your devices. It can't be undone.",
      [
        { text: "Cancel", style: "cancel" },
        { text: "Delete Account", style: "destructive", onPress: () => void run() },
      ],
    );

  return { start, busy };
}

const styles = StyleSheet.create({
  group: { marginHorizontal: GUTTER, borderRadius: 26, overflow: "hidden" },
  control: { padding: 16, gap: 10 },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16 },
  menuRow: { paddingRight: 8 },
  note: { marginHorizontal: GUTTER + 4, marginTop: 8 },
  explainer: { flexDirection: "row", alignItems: "center", gap: 12, padding: 16 },
  iconBadge: { width: 40, height: 40, borderRadius: 20, alignItems: "center", justifyContent: "center" },
  footer: { textAlign: "center", marginTop: 28 },
});
