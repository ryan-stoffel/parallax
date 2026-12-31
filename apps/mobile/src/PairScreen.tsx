// Pairing on the LAN (0065), for a computer not on the account: pick a computer showing a code on
// this network, or type its address, then the code from its Settings > Connections > Pair a device.
import { t } from "i18next";
import { useEffect, useState } from "react";
import {
  ActivityIndicator,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
} from "react-native";

import { discover } from "../modules/pinned-tls";
import { pair, type Saved } from "./host";
import { PHONE } from "./phone";
import { font } from "./theme";
import { Button, Input, Mark, T, useColors } from "./ui";

export function Pairing({
  onPaired,
  onCancel,
}: {
  onPaired: (saved: Saved) => void;
  onCancel: () => void;
}) {
  const c = useColors();
  const [found, setFound] = useState<{ name: string; route: string }[]>();
  const [route, setRoute] = useState("");
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();

  const look = () => {
    setFound(undefined);
    void discover(3).then((hosts) => {
      setFound(hosts);
      if (hosts.length === 1) setRoute(hosts[0]!.route);
    });
  };
  useEffect(look, []);

  async function submit() {
    if (busy || !route.trim() || code.length < 6) return;
    setBusy(true);
    setError(undefined);
    try {
      onPaired(await pair(route.trim(), code, PHONE));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ScrollView
      style={{ backgroundColor: c.background }}
      contentContainerStyle={styles.page}
      keyboardShouldPersistTaps="handled"
    >
      <Mark size={36} />
      <T medium style={{ fontSize: 22, lineHeight: 30, marginTop: 8 }}>
        {t("Pair with your computer")}
      </T>
      <T muted>
        {/* Each name is as the desktop app's Sharing & access shows it. */}
        {t(
          "On your computer, open Settings › {{page}}, turn on {{setting}} and choose {{button}}. Pick it here and enter the code it shows. A paired phone has full control of that computer.",
          { page: t("Sharing & access"), setting: t("Network access"), button: t("Pair a device") },
        )}
      </T>

      <View style={styles.section}>
        <View style={styles.row}>
          <T muted style={{ fontSize: 13 }}>
            {t("On this network")}
          </T>
          {found ? (
            <Pressable onPress={look} accessibilityRole="button">
              <T style={{ fontSize: 13, color: c.accent }}>{t("Look again")}</T>
            </Pressable>
          ) : (
            <ActivityIndicator size="small" />
          )}
        </View>
        {found?.length === 0 && (
          <T muted style={{ fontSize: 13 }}>
            {t("No computer is showing a code. Type its address below.")}
          </T>
        )}
        {found?.map((host) => (
          <Pressable
            key={host.name}
            accessibilityRole="button"
            onPress={() => setRoute(host.route)}
            style={[
              styles.host,
              {
                borderColor: route === host.route ? c.accent : c.border,
                backgroundColor: c.surface,
              },
            ]}
          >
            <T medium>{host.name}</T>
            <T muted style={{ fontSize: 13 }}>
              {host.route}
            </T>
          </Pressable>
        ))}
      </View>

      <Input
        accessibilityLabel={t("Address")}
        placeholder={t("Address, such as 192.168.1.20")}
        value={route}
        onChangeText={setRoute}
        keyboardType="numbers-and-punctuation"
      />
      <Input
        accessibilityLabel={t("Code", { context: "pairing code" })}
        placeholder="7KQ-4M2"
        onChangeText={setCode}
        autoCapitalize="characters"
        textContentType="oneTimeCode"
        returnKeyType="go"
        onSubmitEditing={() => void submit()}
        style={styles.code}
      />
      <Button
        label={busy ? t("Pairing…") : t("Pair")}
        primary
        disabled={busy || !route.trim() || code.length < 6}
        onPress={() => void submit()}
      />
      {error && (
        <T alert style={{ color: c.danger }}>
          {error}
        </T>
      )}
      <Pressable accessibilityRole="button" onPress={onCancel} style={{ alignSelf: "center", padding: 10 }}>
        <T style={{ fontSize: 14, color: c.accent }}>{t("Cancel")}</T>
      </Pressable>
    </ScrollView>
  );
}

const styles = StyleSheet.create({
  page: { padding: 24, paddingTop: 96, gap: 14 },
  section: { gap: 8, marginTop: 8 },
  row: { flexDirection: "row", justifyContent: "space-between", alignItems: "center" },
  host: { borderWidth: 1, borderRadius: 12, padding: 12 },
  code: { fontFamily: font.mono, fontSize: 20, letterSpacing: 4 },
});
