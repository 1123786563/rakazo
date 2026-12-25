import { t } from "@lingui/core/macro";
import "@astryxdesign/core/astryx.css";
import "@astryxdesign/theme-neutral/theme.css";
import "@astryxdesign/theme-neutral/fonts.css";
import { Button } from "@astryxdesign/core/Button";
import { Card } from "@astryxdesign/core/Card";
import {
  ChatComposer,
  ChatComposerInput,
  ChatLayout,
  ChatMessage,
  ChatMessageBubble,
  ChatMessageList,
} from "@astryxdesign/core/Chat";
import { Dialog, DialogHeader } from "@astryxdesign/core/Dialog";
import { Drawer } from "@astryxdesign/core/Drawer";
import {
  DropdownMenu,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
} from "@astryxdesign/core/DropdownMenu";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import {
  HStack,
  Layout,
  LayoutContent,
  LayoutPanel,
  StackItem,
  VStack,
} from "@astryxdesign/core/Layout";
import zh from "@astryxdesign/core/locales/zh-CN.generated.js";
import { Text } from "@astryxdesign/core/Text";
import { Theme } from "@astryxdesign/core/theme";
import { neutralTheme } from "@astryxdesign/theme-neutral/built";
import type { AppearancePreference } from "@rakazo/ui-tokens";
import {
  normalizeAppearancePreference,
  persistAppearancePreference,
  resolveAppearance,
  resolveAppearancePreference,
} from "@rakazo/ui-tokens";
import { LogoAvatar, SectionHeading } from "@rakazo/ui-web";
import { Button as HostButton } from "@rakazo/ui-web/components/ui/button";
import { Input } from "@rakazo/ui-web/components/ui/input";
import * as stylex from "@stylexjs/stylex";
import {
  ArrowLeft,
  Check,
  ChevronRight,
  CircleDashed,
  FileSpreadsheet,
  FileText,
  FolderOpen,
  Inbox,
  Laptop,
  Maximize2,
  MessageCircle,
  Monitor,
  Moon,
  PanelLeft,
  PanelRight,
  Sun,
  X,
} from "lucide-react";
import type { ReactNode } from "react";
import { useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { proposal } from "./design-tokens.json";
import type sources from "./sources.json";
import { outcome, useProjection } from "./state.mjs";
import { Summary } from "./summary";

type Report = {
  notes: typeof sources;
  revision: string;
  version: number;
  phase: "waiting" | "saved" | "rejected" | "unknown";
};
type Panel = "task" | "computer";
type Screen = "single" | "double" | "triple";
const styles = stylex.create({
  frame: {
    height: "100dvh",
    minWidth: 0,
    backgroundColor: "var(--background)",
    color: "var(--foreground)",
  },
  rail: { backgroundColor: "var(--sidebar)", minHeight: "100%" },
  header: {
    minHeight: "4rem",
    borderBottomColor: "var(--border)",
    borderBottomStyle: "solid",
    borderBottomWidth: "thin",
  },
  grow: { flexGrow: 1, flexBasis: 0, minHeight: 0, minWidth: 0 },
  results: { maxWidth: "37.75rem", overflowWrap: "anywhere" },
  grid: {
    width: "100%",
    textAlign: "start",
    fontVariantNumeric: "tabular-nums",
    borderCollapse: "collapse",
  },
  cell: {
    textAlign: "start",
    fontWeight: 500,
    paddingBlock: "0.65rem",
    borderBottomColor: "var(--border)",
    borderBottomStyle: "solid",
    borderBottomWidth: "thin",
  },
});

const sidebar = matchMedia(`(min-width: ${proposal.minInlineSidebar}px)`);
const detail = matchMedia(`(min-width: ${proposal.minInlineDetail}px)`);
const darkMode = matchMedia("(prefers-color-scheme: dark)");
function observe(listener: () => void) {
  const queries = [sidebar, detail, darkMode];
  for (const query of queries) query.addEventListener("change", listener);
  return () => {
    for (const query of queries) query.removeEventListener("change", listener);
  };
}
function width(): Screen {
  return detail.matches ? "triple" : sidebar.matches ? "double" : "single";
}
function listen(reload: () => void) {
  const signals = new EventSource("/signal");
  signals.onopen = reload;
  signals.onmessage = reload;
  window.addEventListener("focus", reload);
  return () => {
    signals.close();
    window.removeEventListener("focus", reload);
  };
}

function Appearance({
  preference,
  change,
}: {
  preference: AppearancePreference;
  change: (value: AppearancePreference) => void;
}) {
  return (
    <DropdownMenu
      presentation="popover"
      alignment="end"
      hasChevron={false}
      button={{
        label: t`外观`,
        variant: "ghost",
        isIconOnly: true,
        icon:
          preference === "system" ? (
            <Laptop size={17} />
          ) : preference === "dark" ? (
            <Moon size={17} />
          ) : (
            <Sun size={17} />
          ),
      }}
    >
      <DropdownMenuRadioGroup
        label={t`外观`}
        value={preference}
        onChange={(value) => change(normalizeAppearancePreference(value))}
      >
        <DropdownMenuRadioItem value="system" label={t`跟随系统`} icon={<Laptop size={16} />} />
        <DropdownMenuRadioItem value="light" label={t`浅色`} icon={<Sun size={16} />} />
        <DropdownMenuRadioItem value="dark" label={t`深色`} icon={<Moon size={16} />} />
      </DropdownMenuRadioGroup>
    </DropdownMenu>
  );
}

function Sidebar({
  report,
  open,
  close,
}: {
  report: Report;
  open: (p: Panel) => void;
  close: () => void;
}) {
  const [filter, setFilter] = useState("");
  const [selected, select] = useState("");
  const results = report.notes.filter((note) =>
    [note.company, note.update, note.category].join("").includes(filter.trim()),
  );
  return (
    <VStack
      as="nav"
      aria-label={t`工作区`}
      paddingInline={4}
      paddingBlock={5}
      gap={6}
      xstyle={styles.rail}
    >
      <HStack hAlign="between" vAlign="center">
        <HStack gap={2} vAlign="center">
          <LogoAvatar identity="assistant" motion={false} size={26} />
          <Text size="lg" weight="semibold">
            Rakazo
          </Text>
        </HStack>
        <HostButton variant="ghost" size="icon" aria-label={t`收起导航`} onClick={close}>
          <PanelLeft />
        </HostButton>
      </HStack>
      <VStack gap={2}>
        <HStack gap={2} vAlign="center" paddingInline={2}>
          <Inbox size={15} />
          <Text color="secondary" type="supporting">
            {report.phase === "waiting" ? t`待我确认` : t`最近任务`}
          </Text>
        </HStack>
        <HostButton
          variant="secondary"
          size="lg"
          aria-current="page"
          className="justify-start"
          onClick={() => open("task")}
        >
          <MessageCircle />
          {t`产品更新对照`}
        </HostButton>
      </VStack>
      <VStack gap={3}>
        <HStack gap={2} paddingInline={2} vAlign="center">
          <FolderOpen size={15} />
          <Text color="secondary" type="supporting">
            {t`参考资料`}
          </Text>
        </HStack>
        <Input
          type="search"
          aria-label={t`筛选资料`}
          placeholder={t`查找资料`}
          value={filter}
          onChange={(e) => setFilter(e.currentTarget.value)}
        />
        {results.map((note) => (
          <VStack key={note.source} gap={1}>
            <HostButton
              variant="ghost"
              className="justify-start"
              aria-expanded={selected === note.source}
              onClick={() => select(selected === note.source ? "" : note.source)}
            >
              <FileText />
              {note.company} · {note.category}
            </HostButton>
            {selected === note.source && (
              <VStack paddingInline={3} gap={1}>
                <Text size="sm" color="secondary">
                  {note.date}
                </Text>
                <Text>{note.update}</Text>
              </VStack>
            )}
          </VStack>
        ))}
        {!results.length && <Text color="secondary">{t`没有匹配的资料`}</Text>}
      </VStack>
    </VStack>
  );
}

function Sheet({ report }: { report: Report }) {
  return (
    <VStack gap={3}>
      <HStack gap={2} vAlign="center">
        <FileSpreadsheet size={17} />
        <Text weight="medium">{t`产品更新对照 · 第 ${report.version} 版`}</Text>
      </HStack>
      <table aria-label={t`更新对照表`} {...stylex.props(styles.grid)}>
        <thead>
          <tr>
            {[t`发布方`, t`日期`, t`更新`].map((label) => (
              <th key={label} {...stylex.props(styles.cell)}>
                <Text color="secondary" size="sm">
                  {label}
                </Text>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {report.notes.map((note) => (
            <tr key={note.source}>
              {[note.company, note.date.slice(5).replace("-", "/"), note.update].map((value) => (
                <td key={value} {...stylex.props(styles.cell)}>
                  <Text>{value}</Text>
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </VStack>
  );
}

function Inspector({
  report,
  panel,
  open,
  close,
  narrow,
}: {
  report: Report;
  panel: Panel;
  open: (p: Panel) => void;
  close: () => void;
  narrow: boolean;
}) {
  const [zoom, setZoom] = useState(false);
  const pending = report.phase === "waiting";
  return (
    <VStack
      as="aside"
      aria-label={panel === "task" ? t`任务详情` : t`电脑预览`}
      gap={6}
      paddingBlockEnd={5}
    >
      <HStack xstyle={styles.header} hAlign="between" vAlign="center" paddingInline={4}>
        {panel === "computer" && (
          <HostButton
            variant="ghost"
            size="icon"
            aria-label={t`返回任务详情`}
            onClick={() => open("task")}
          >
            <ArrowLeft />
          </HostButton>
        )}
        <Text as="h2" weight="semibold">
          {panel === "task" ? t`任务详情` : t`任务电脑`}
        </Text>
        <HostButton
          variant="ghost"
          size="icon"
          aria-label={narrow ? t`返回会话` : t`关闭详情`}
          onClick={close}
        >
          <X />
        </HostButton>
      </HStack>
      {panel === "task" ? (
        <VStack paddingInline={5} gap={8}>
          <VStack gap={4}>
            <SectionHeading variant="label">{t`进度`}</SectionHeading>
            {[t`读取三份资料`, t`核对发布日期`, t`生成对照报告`].map((item) => (
              <HStack key={item} gap={3} vAlign="center">
                <Check size={16} />
                <Text>{item}</Text>
              </HStack>
            ))}
            <HStack gap={3} vAlign="center">
              {pending || report.phase === "unknown" ? (
                <CircleDashed size={16} />
              ) : (
                <Check size={16} />
              )}
              <Text weight="medium">
                {
                  {
                    waiting: t`等待确认保存`,
                    saved: t`已保存`,
                    rejected: t`已拒绝`,
                    unknown: t`保存结果待核对`,
                  }[report.phase]
                }
              </Text>
            </HStack>
          </VStack>
          <VStack gap={4}>
            <SectionHeading variant="label">{t`核对记录`}</SectionHeading>
            {report.notes.map((note) => (
              <HStack key={note.source} vAlign="center" hAlign="between">
                <Text>
                  {note.company} · {note.update}
                </Text>
                <Text color="secondary" size="sm" hasTabularNumbers>
                  {note.date}
                </Text>
              </HStack>
            ))}
          </VStack>
          <HostButton variant="outline" size="lg" onClick={() => open("computer")}>
            <Monitor />
            {t`查看电脑`}
          </HostButton>
        </VStack>
      ) : (
        <VStack gap={5} paddingInline={4}>
          <HStack gap={3} vAlign="center" hAlign="between">
            <Text color="secondary">{t`只读快照`}</Text>
            <HostButton
              variant="ghost"
              size="icon"
              aria-label={t`放大预览`}
              onClick={() => setZoom(true)}
            >
              <Maximize2 />
            </HostButton>
          </HStack>
          <Card variant="muted" padding={3}>
            <Sheet report={report} />
          </Card>
          <Text color="secondary" size="sm">
            {t`合成资料 · 未连接远程电脑`}
          </Text>
          <Dialog isOpen={zoom} onOpenChange={setZoom} width="40rem">
            <VStack gap={5}>
              <DialogHeader title={t`只读快照`} onOpenChange={setZoom} />
              <Sheet report={report} />
            </VStack>
          </Dialog>
        </VStack>
      )}
    </VStack>
  );
}

function Conversation({
  report,
  busy,
  notice,
  decide,
  open,
  toolbar,
}: {
  report: Report;
  busy: boolean;
  notice: string;
  decide: (answer: "approve" | "reject") => Promise<void>;
  open: (p: Panel) => void;
  toolbar: ReactNode;
}) {
  const [confirm, setConfirm] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [comments, setComments] = useState<{ id: string; text: string }[]>([]);
  const [expanded, setExpanded] = useState(false);
  const waiting = report.phase === "waiting";
  const showConfirm = waiting && confirm === report.revision;
  return (
    <VStack height="100%" as="section" aria-label={t`会话`}>
      {toolbar}
      <VStack xstyle={styles.grow}>
        <ChatLayout
          density="spacious"
          composer={
            <ChatComposer
              value={draft}
              onChange={setDraft}
              onSubmit={(text) => {
                if (text.trim())
                  setComments((list) => [...list, { id: crypto.randomUUID(), text: text.trim() }]);
                setDraft("");
              }}
              placeholder={t`添加本地批注…`}
              input={<ChatComposerInput label={t`添加本地批注`} hasHistory={false} />}
            />
          }
        >
          <ChatMessageList align="top" gap={5}>
            <ChatMessage sender="user">
              <ChatMessageBubble>
                <Text>比较三份产品更新，整理成报告。发布日期都相隔一周吗？</Text>
              </ChatMessageBubble>
            </ChatMessage>
            <ChatMessage
              sender="assistant"
              name={t`个人助手`}
              avatar={<LogoAvatar identity="assistant" motion={false} size={30} />}
            >
              <ChatMessageBubble variant="ghost">
                <VStack gap={4} xstyle={styles.results}>
                  <Summary />
                  <Text>
                    只有前两次相隔一周。12 月 1 日到 8 日相隔 7 天，8 日到 16 日相隔 8 天。
                  </Text>
                  <Card padding={4}>
                    <VStack gap={4}>
                      <HStack gap={3} vAlign="center">
                        <FileSpreadsheet size={22} strokeWidth={1.6} />
                        <StackItem size="fill">
                          <VStack gap={1}>
                            <Text weight="semibold">{t`产品更新对照`}</Text>
                            <Text size="sm" color="secondary">
                              {t`第 ${report.version} 版 · 3 份资料`}
                            </Text>
                          </VStack>
                        </StackItem>
                        <HostButton variant="ghost" size="sm" onClick={() => open("computer")}>
                          {t`预览`}
                          <ChevronRight />
                        </HostButton>
                      </HStack>
                      {notice && waiting && <Text as="p">{notice}</Text>}
                      {report.phase === "waiting" ? (
                        <HStack gap={3} vAlign="center" hAlign="between" wrap="wrap">
                          <Text size="sm" color="secondary">
                            {t`保存到个人资料库？`}
                          </Text>
                          <Button
                            label={t`核对并答复`}
                            size="sm"
                            variant="primary"
                            isDisabled={busy}
                            onClick={() => setConfirm(report.revision)}
                          />
                        </HStack>
                      ) : (
                        <output>{outcome[report.phase]}</output>
                      )}
                    </VStack>
                  </Card>
                  <HStack>
                    <HostButton
                      size="sm"
                      variant="text"
                      aria-expanded={expanded}
                      onClick={() => setExpanded(!expanded)}
                    >
                      {expanded ? t`收起核算` : t`查看日期核算`}
                    </HostButton>
                  </HStack>
                  {expanded && <Text color="secondary">8 − 1 = 7 天，16 − 8 = 8 天。</Text>}
                </VStack>
              </ChatMessageBubble>
            </ChatMessage>
            {comments.map((comment) => (
              <ChatMessage key={comment.id} sender="user" name={t`本地批注`}>
                <ChatMessageBubble>
                  <Text wordBreak="break-all">{comment.text}</Text>
                </ChatMessageBubble>
              </ChatMessage>
            ))}
          </ChatMessageList>
        </ChatLayout>
      </VStack>
      <Dialog
        isOpen={showConfirm}
        purpose="form"
        onOpenChange={(value) => {
          if (!value) setConfirm(null);
        }}
      >
        <VStack gap={5}>
          <DialogHeader title={t`保存到个人资料库？`} />
          <VStack gap={2}>
            <Text weight="medium">{t`《产品更新对照》第 ${report.version} 版`}</Text>
            <Text color="secondary">{t`仅自己可见。免费，可移除。`}</Text>
          </VStack>
          <HStack gap={2} hAlign="end" wrap="wrap">
            <Button
              variant="ghost"
              label={t`取消`}
              isDisabled={busy}
              onClick={() => setConfirm(null)}
            />
            <Button label={t`拒绝`} isDisabled={busy} onClick={() => decide("reject")} />
            <Button
              label={t`允许保存`}
              variant="primary"
              isDisabled={busy}
              onClick={() => decide("approve")}
            />
          </HStack>
        </VStack>
      </Dialog>
    </VStack>
  );
}

function Task({ appearance }: { appearance: ReactNode }) {
  const screen = useSyncExternalStore(observe, width);
  const { view, answer, notice, busy, reload } = useProjection("", listen);
  const [hideRail, setHideRail] = useState(false);
  const [tray, setTray] = useState<Panel | "sidebar" | null>(null);
  const [docked, setDocked] = useState<Panel | null>("task");
  const trigger = useRef<HTMLButtonElement>(null);
  const visibleSidebar = screen !== "single" && !hideRail;
  const inline = screen === "triple";
  const panel = inline ? docked : tray === "sidebar" ? null : tray;
  useLayoutEffect(() => {
    if (inline || (screen === "double" && tray === "sidebar")) setTray(null);
  }, [inline, screen, tray]);
  if (view.phase === "loading") return <Text>{t`正在读取委托…`}</Text>;
  if (view.phase === "denied") return <Text>{t`无权查看此委托。`}</Text>;
  if (view.phase === "offline") return <Button label={t`重新读取委托`} onClick={reload} />;
  const report = view as Report;
  function open(next: Panel) {
    if (inline) setDocked(next);
    else setTray(next);
  }
  function close() {
    if (inline) {
      setDocked(null);
      trigger.current?.focus();
    } else setTray(null);
  }
  const rail = (
    <Sidebar
      report={report}
      open={open}
      close={() => (screen === "single" ? setTray(null) : setHideRail(true))}
    />
  );
  const inspector = panel && (
    <Inspector report={report} panel={panel} open={open} close={close} narrow={!inline} />
  );
  const toolbar = (
    <HStack
      hAlign="between"
      paddingInline={screen === "single" ? 3 : 5}
      xstyle={styles.header}
      vAlign="center"
      gap={2}
    >
      {!visibleSidebar && (
        <HostButton
          variant="ghost"
          size="icon"
          aria-label={t`打开导航`}
          onClick={() => (screen === "single" ? setTray("sidebar") : setHideRail(false))}
        >
          <PanelLeft />
        </HostButton>
      )}
      <StackItem size="fill">
        <Text as="h1" size="lg" weight="semibold" maxLines={1}>
          {t`个人助手`}
        </Text>
      </StackItem>
      {appearance}
      <HostButton
        variant="ghost"
        size="icon"
        ref={trigger}
        aria-label={panel ? t`收起详情` : t`打开详情`}
        aria-expanded={!!panel}
        onClick={() => (panel ? close() : open("task"))}
      >
        <PanelRight />
      </HostButton>
    </HStack>
  );
  return (
    <VStack xstyle={styles.frame}>
      <Layout
        height="fill"
        start={
          visibleSidebar && (
            <LayoutPanel width={proposal.sidebar} padding={0} hasDivider>
              {rail}
            </LayoutPanel>
          )
        }
        content={
          <LayoutContent padding={0} isScrollable={false}>
            <Conversation
              report={report}
              toolbar={toolbar}
              busy={busy}
              notice={notice}
              decide={answer}
              open={open}
            />
          </LayoutContent>
        }
        end={
          inline &&
          panel && (
            <LayoutPanel width={proposal.detail} padding={0} hasDivider>
              {inspector}
            </LayoutPanel>
          )
        }
      />
      {screen === "double" && (
        <Drawer
          label={t`任务面板`}
          width={proposal.detail}
          padding={0}
          isOpen={!!panel}
          onOpenChange={(value) => {
            if (!value) close();
          }}
        >
          {inspector}
        </Drawer>
      )}
      {screen === "single" && (
        <Dialog
          aria-label={tray === "sidebar" ? t`导航` : t`任务面板`}
          variant="fullscreen"
          padding={0}
          isOpen={!!tray}
          onOpenChange={(value) => {
            if (!value) setTray(null);
          }}
        >
          {tray === "sidebar" ? rail : inspector}
        </Dialog>
      )}
    </VStack>
  );
}

export function Workspace({ children }: { children?: ReactNode }) {
  const [preference, setPreference] = useState<AppearancePreference>(() =>
    resolveAppearancePreference(),
  );
  const system = useSyncExternalStore(observe, () => (darkMode.matches ? "dark" : "light"));
  const mode = resolveAppearance(preference, system);
  useLayoutEffect(() => {
    document.documentElement.dataset.theme = mode;
  }, [mode]);
  const appearance = (
    <Appearance
      preference={preference}
      change={(value) => {
        setPreference(value);
        persistAppearancePreference(value);
      }}
    />
  );
  return (
    <>
      {children}
      <InternationalizationProvider locale="zh-CN" messages={{ "zh-CN": zh }}>
        <Theme theme={neutralTheme} mode={mode}>
          {children ? <Button label={t`主题按钮`} /> : <Task appearance={appearance} />}
        </Theme>
      </InternationalizationProvider>
    </>
  );
}
