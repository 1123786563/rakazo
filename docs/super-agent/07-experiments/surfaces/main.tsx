import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "@astryxdesign/theme-neutral/fonts.css";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import { ChatMessage, ChatMessageBubble, ChatMessageList } from "@astryxdesign/core/Chat";
import { HStack, Layout, LayoutContent, VStack } from "@astryxdesign/core/Layout";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import * as stylex from "@stylexjs/stylex";
import { useState, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { outcome, useProjection } from "./state.mjs";

const styles = stylex.create({
  root: { minHeight: "100dvh" },
  side: { flexBasis: "24%", flexShrink: 0, minWidth: 0 },
  sheet: { flexBasis: "36%", flexShrink: 0, minWidth: 0 },
  thread: { minWidth: 0, flexGrow: 1, flexBasis: 0 },
  centered: { marginInline: "auto", maxWidth: "76rem" },
});
const query = matchMedia("(min-width: 62rem)");
const subscribe = (fn: () => void) => {
  query.addEventListener("change", fn);
  return () => query.removeEventListener("change", fn);
};
function listen(reload) {
  const signals = new EventSource("/signal");
  signals.onopen = reload;
  signals.onmessage = reload;
  window.addEventListener("focus", reload);
  return () => {
    signals.close();
    window.removeEventListener("focus", reload);
  };
}
function Workspace() {
  const wide = useSyncExternalStore(subscribe, () => query.matches);
  const { view, answer, notice, busy, reload } = useProjection("", listen);
  const [report, showReport] = useState(false);
  const [collapsed, collapse] = useState(false);
  const [history, showHistory] = useState(false);
  const details = wide ? !collapsed : report;
  if (view.phase === "loading") return <Text>正在读取委托…</Text>;
  if (view.phase === "denied") return <Text>无权查看此委托。</Text>;
  if (view.phase === "offline") return <Button label="重新读取委托" onClick={reload} />;
  return (
    <VStack xstyle={styles.root}>
      <Layout
        height="auto"
        content={
          <LayoutContent padding={0} role="region" label="委托">
            <HStack xstyle={styles.centered} vAlign="start">
              {wide && (
                <VStack gap={6} padding={5} xstyle={styles.side}>
                  <Heading level={2}>Rakazo</Heading>
                  <VStack gap={2} hAlign="start">
                    <Text color="secondary" size="sm">
                      会话
                    </Text>
                    <Text weight="semibold">个人助手</Text>
                  </VStack>
                </VStack>
              )}
              {(wide || !report) && (
                <VStack gap={6} padding={5} xstyle={styles.thread}>
                  <HStack vAlign="center" hAlign="between" wrap="wrap" gap={2}>
                    <Heading level={1}>产品更新对照</Heading>
                    <Button
                      size="sm"
                      variant="ghost"
                      label={details ? "收起报告" : "查看报告"}
                      onClick={() => (wide ? collapse(!collapsed) : showReport(true))}
                    />
                  </HStack>
                  <ChatMessageList>
                    <ChatMessage sender="user">
                      <ChatMessageBubble>
                        <Text>比较三份产品更新，把结果整理成报告。</Text>
                      </ChatMessageBubble>
                    </ChatMessage>
                    <ChatMessage sender="assistant" name={wide ? undefined : "个人助手"}>
                      <ChatMessageBubble variant="ghost">
                        <VStack gap={3}>
                          <Text>
                            三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。
                          </Text>
                          <HStack>
                            <Button
                              label={history ? "收起进度" : "查看进度"}
                              size="sm"
                              variant="ghost"
                              aria-expanded={history}
                              onClick={() => showHistory(!history)}
                            />
                          </HStack>
                          {history && (
                            <Text size="sm" color="secondary">
                              已读取三份资料，逐项核对了更新日期和出处。
                            </Text>
                          )}
                        </VStack>
                      </ChatMessageBubble>
                    </ChatMessage>
                  </ChatMessageList>
                  <Card padding={4}>
                    <VStack gap={3}>
                      {notice && <Text>{notice}</Text>}
                      {view.phase === "waiting" ? (
                        <>
                          <Heading level={3}>保存到个人资料库？</Heading>
                          <Text color="secondary">
                            《产品更新对照》第 {view.version} 版，仅自己可见。免费，可移除。
                          </Text>
                          <HStack gap={2} wrap="wrap" hAlign="end">
                            <Button
                              label="拒绝"
                              isDisabled={busy}
                              onClick={() => answer("reject")}
                            />
                            <Button
                              variant="primary"
                              label="允许保存"
                              isDisabled={busy}
                              onClick={() => answer("approve")}
                            />
                          </HStack>
                        </>
                      ) : (
                        <Text>{outcome[view.phase]}</Text>
                      )}
                    </VStack>
                  </Card>
                </VStack>
              )}
              {details && (
                <VStack gap={5} padding={5} xstyle={wide ? styles.sheet : styles.thread}>
                  <HStack hAlign="between" vAlign="center">
                    <Text color="secondary">报告 · 第 {view.version} 版</Text>
                    {!wide && (
                      <Button label="返回会话" size="sm" onClick={() => showReport(false)} />
                    )}
                  </HStack>
                  <Heading level={2}>三份更新对照</Heading>
                  {view.notes.map((n) => (
                    <VStack gap={1} key={n.source}>
                      <Text size="sm" color="secondary">
                        {n.company} · {n.date}
                      </Text>
                      <Text weight="semibold">{n.update}</Text>
                    </VStack>
                  ))}
                  <Text>最新一项是丙于 12 月 16 日发布的共享审批。</Text>
                </VStack>
              )}
            </HStack>
          </LayoutContent>
        }
      />
    </VStack>
  );
}
createRoot(document.getElementById("app")!).render(
  <Theme theme={neutralTheme} mode="system">
    <Workspace />
  </Theme>,
);
