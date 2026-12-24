import { registerRootComponent } from "expo";
import { useState } from "react";
import {
  Alert,
  AppState,
  Button,
  Platform,
  PlatformColor,
  ScrollView,
  StyleSheet,
  Text,
  View,
} from "react-native";
import { SafeAreaProvider, SafeAreaView } from "react-native-safe-area-context";
import { outcome, useProjection } from "./state.mjs";

function listen(reload) {
  reload();
  const subscription = AppState.addEventListener("change", (state) => {
    if (state === "active") reload();
  });
  return () => subscription.remove();
}

const ios = Platform.OS === "ios";
const ink = ios ? PlatformColor("label") : PlatformColor("?android:attr/textColorPrimary");
const surface = ios
  ? PlatformColor("systemBackground")
  : PlatformColor("?android:attr/colorBackground");
const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: surface },
  page: { gap: 20, padding: 20 },
  group: { gap: 8 },
  title: { fontSize: 24, fontWeight: "600", color: ink },
  heading: { fontSize: 18, fontWeight: "600", color: ink },
  text: { fontSize: 17, lineHeight: 24, color: ink },
});

export function Conversation({ origin }) {
  const { view, answer, busy, notice, reload } = useProjection(
    origin ?? (ios ? "http://127.0.0.1:41290" : "http://10.0.2.2:41290"),
    listen,
  );
  const [report, setReport] = useState(false);
  const [history, setHistory] = useState(false);
  if (view.phase === "loading") return <Text style={styles.text}>正在读取委托…</Text>;
  if (view.phase === "denied") return <Text style={styles.text}>无权查看此委托。</Text>;
  if (view.phase === "offline") return <Button title="重新读取委托" onPress={reload} />;
  const scope = "《产品更新对照》第 " + view.version + " 版，仅自己可见。免费，可移除。";
  const confirm = () =>
    Alert.alert("保存到个人资料库？", scope, [
      { text: "取消", style: "cancel" },
      { text: "拒绝", onPress: () => answer("reject") },
      { text: "允许保存", onPress: () => answer("approve") },
    ]);
  if (report)
    return (
      <>
        <Button title="返回会话" onPress={() => setReport(false)} />
        <Text accessibilityRole="header" style={styles.title}>
          三份更新对照 · 第 {view.version} 版
        </Text>
        {view.notes.map((n) => (
          <View style={styles.group} key={n.source}>
            <Text style={styles.text}>
              {n.company} · {n.date}
            </Text>
            <Text style={styles.heading}>{n.update}</Text>
          </View>
        ))}
        <Text style={styles.text}>最新一项是丙于 12 月 16 日发布的共享审批。</Text>
      </>
    );
  return (
    <>
      <Text accessibilityRole="header" style={styles.title}>
        产品更新对照
      </Text>
      <Text style={styles.text}>比较三份产品更新，把结果整理成报告。</Text>
      <View style={styles.group}>
        <Text style={styles.heading}>个人助手</Text>
        <Text style={styles.text}>
          三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。
        </Text>
        <Button title={history ? "收起进度" : "查看进度"} onPress={() => setHistory(!history)} />
        {history && <Text style={styles.text}>已读取三份资料，逐项核对了更新日期和出处。</Text>}
        <Button title="查看报告" onPress={() => setReport(true)} />
      </View>
      {notice ? <Text style={styles.text}>{notice}</Text> : null}
      {view.phase === "waiting" ? (
        <View style={styles.group}>
          <Text style={styles.text}>{scope}</Text>
          <Button disabled={busy} title="确认是否保存到个人资料库" onPress={confirm} />
        </View>
      ) : (
        <Text accessibilityLiveRegion="polite" style={styles.text}>
          {outcome[view.phase]}
        </Text>
      )}
    </>
  );
}
function Probe() {
  return (
    <SafeAreaProvider>
      <SafeAreaView style={styles.screen}>
        <ScrollView contentContainerStyle={styles.page}>
          <Conversation />
        </ScrollView>
      </SafeAreaView>
    </SafeAreaProvider>
  );
}
registerRootComponent(Probe);
