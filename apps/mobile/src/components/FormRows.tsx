import { Host, Toggle } from "@expo/ui/swift-ui";
import { labelsHidden, tint } from "@expo/ui/swift-ui/modifiers";
import { SymbolView } from "expo-symbols";
import type { ReactNode } from "react";
import { StyleSheet, Text, View } from "react-native";
import type { SymbolName } from "@/components/ui";
import { GUTTER, type, useTheme } from "@/lib/theme";

/** A rounded card of rows, as in Settings. */
export function FormGroup({ children }: { children: ReactNode }) {
  const theme = useTheme();
  return <View style={[styles.group, { backgroundColor: theme.surface }]}>{children}</View>;
}

export function FormDivider() {
  const theme = useTheme();
  return <View style={[styles.divider, { backgroundColor: theme.divider }]} />;
}

/** Icon, label, optional detail, and a switch. */
export function ToggleRow({
  icon,
  label,
  detail,
  value,
  onChange,
}: {
  icon: SymbolName;
  label: string;
  detail?: string;
  value: boolean;
  onChange: (value: boolean) => void;
}) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <SymbolView name={icon} size={18} tintColor={theme.accent} />
      <View style={{ flex: 1, gap: 2 }}>
        <Text style={[type.label, { color: theme.text, fontSize: 15 }]}>{label}</Text>
        {!!detail && <Text style={[type.meta, { color: theme.muted }]}>{detail}</Text>}
      </View>
      <Host matchContents colorScheme={theme.scheme}>
        <Toggle label={label} isOn={value} onIsOnChange={onChange} modifiers={[labelsHidden(), tint(theme.accent)]} />
      </Host>
    </View>
  );
}

/** Icon, label, and a value on the right. */
export function InfoRow({ icon, label, value }: { icon: SymbolName; label: string; value: string }) {
  const theme = useTheme();
  return (
    <View style={styles.row}>
      <SymbolView name={icon} size={18} tintColor={theme.accent} />
      <Text style={[type.label, { color: theme.text, flex: 1, fontSize: 15 }]}>{label}</Text>
      <Text style={[type.metaStrong, { color: theme.muted }]}>{value}</Text>
    </View>
  );
}

const styles = StyleSheet.create({
  group: { marginHorizontal: GUTTER, borderRadius: 26, overflow: "hidden" },
  divider: { height: StyleSheet.hairlineWidth, marginLeft: 16 },
  row: { flexDirection: "row", alignItems: "center", gap: 12, minHeight: 52, paddingHorizontal: 16, paddingVertical: 8 },
});
