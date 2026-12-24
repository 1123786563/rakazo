import "@astryxdesign/core/reset.css";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "@astryxdesign/theme-neutral/fonts.css";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import { Theme } from "@astryxdesign/core/theme";
import { Layout, LayoutContent, HStack, VStack } from "@astryxdesign/core/Layout";
import { ChatMessage, ChatMessageBubble, ChatMessageList } from "@astryxdesign/core/Chat";
import { Heading, Text } from "@astryxdesign/core/Text";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import * as stylex from "@stylexjs/stylex";
import { createRoot } from "react-dom/client";
import { useState, useSyncExternalStore } from "react";
import { next, initial } from "./state.mjs";

const styles = stylex.create({
  root: { minHeight:"100dvh" },
  side: { flexBasis:"24%", flexShrink:0, minWidth:0 },
  sheet: { flexBasis:"36%", flexShrink:0, minWidth:0 },
  thread: { minWidth:0, flexGrow:1, flexBasis:0 },
  centered: { marginInline:"auto", maxWidth:"76rem" },
});
const query = matchMedia("(min-width: 62rem)");
const subscribe = (fn:()=>void) => {
  query.addEventListener("change",fn);
  return ()=>query.removeEventListener("change",fn);
};
function Workspace() {
  const wide = useSyncExternalStore(subscribe,()=>query.matches);
  const [model, setModel] = useState(initial);
  const [details, showDetails] = useState(wide);
  const [history, showHistory] = useState(false);
  const pending = model.phase === "waiting";
  const decision = model.phase === "approved" ? "已允许保存到个人资料库。" : "已拒绝保存。报告仍保留在本次会话中。";
  return <VStack xstyle={styles.root}>
    <Layout height="auto" content={<LayoutContent padding={0} role="region" label="委托">
      <HStack xstyle={styles.centered} vAlign="start">
        {wide && <VStack gap={6} padding={5} xstyle={styles.side}>
          <Heading level={2}>Rakazo</Heading>
          <VStack gap={2} hAlign="start">
            <Text color="secondary" size="sm">消息</Text>
            <Text weight="semibold">个人助手</Text>
          </VStack>
          <VStack gap={2} hAlign="start">
            <Text color="secondary" size="sm">当前委托</Text>
            <Text weight="medium">产品更新对照</Text>
            <Text size="sm" color="secondary">{pending?"等我确认":"已处理"}</Text>
          </VStack>
        </VStack>}
        {(wide || !details) && <VStack gap={6} padding={5} xstyle={styles.thread}>
          <HStack vAlign="center" hAlign="between" wrap="wrap" gap={2}>
            <Heading level={1}>产品更新对照</Heading>
            <Button size="sm" variant="ghost" label={details?"收起报告":"查看报告"} onClick={()=>showDetails(!details)} />
          </HStack>
          <ChatMessageList>
            <ChatMessage sender="user">
              <ChatMessageBubble><Text>比较三份产品更新，把结果整理成报告。</Text></ChatMessageBubble>
            </ChatMessage>
            <ChatMessage sender="assistant" name="个人助手">
              <ChatMessageBubble variant="ghost">
                <VStack gap={3}>
                  <Text>三份资料都已核对。甲改进了离线访问，乙增加了导出功能，丙调整了共享权限。</Text>
                  <HStack><Button label={history?"收起进度":"查看进度"} size="sm" variant="ghost" onClick={()=>showHistory(!history)} /></HStack>
                  {history && <Text size="sm" color="secondary">已读取三份资料，逐项核对了更新日期和出处。</Text>}
                </VStack>
              </ChatMessageBubble>
            </ChatMessage>
          </ChatMessageList>
          <Card padding={4}>
            {pending ? <VStack gap={3}>
              <Heading level={3}>保存到个人资料库？</Heading>
              <Text color="secondary">《产品更新对照》第 1 版，仅自己可见。</Text>
              <HStack gap={2} wrap="wrap" hAlign="end">
                <Button label="拒绝" onClick={()=>setModel(next(model,"reject",1))}/>
                <Button variant="primary" label="允许保存" onClick={()=>setModel(next(model,"approve",1))}/>
              </HStack>
            </VStack> : <Text>{decision}</Text>}
          </Card>
        </VStack>}
        {details && <VStack gap={5} padding={5} xstyle={wide?styles.sheet:styles.thread}>
          <HStack hAlign="between" vAlign="center">
            <Text color="secondary">报告 · 第 1 版</Text>
            {!wide && <Button label="返回会话" size="sm" onClick={()=>showDetails(false)}/>}
          </HStack>
          <Heading level={2}>三份更新对照</Heading>
          {model.notes.map(n=><VStack gap={1} key={n.source}>
            <Text size="sm" color="secondary">{n.company} · {n.date}</Text>
            <Text weight="semibold">{n.update}</Text>
          </VStack>)}
          <Text>最新一项是丙于 12 月 16 日发布的共享审批。</Text>
        </VStack>}
      </HStack>
    </LayoutContent>}/>
  </VStack>;
}
createRoot(document.getElementById("app")!).render(<Theme theme={neutralTheme}><Workspace/></Theme>);
