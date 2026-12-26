import { useCallback, useEffect, useRef, useState } from "react";

// Two transports, one interpretation of the synthetic snapshot.
export const outcome = {
  rejected: "已拒绝保存。报告仍可在会话中查看。",
  saved: "已保存到个人资料库，仅自己可见。",
  unknown: "保存结果待核对。请先查看记录，避免重复保存。",
};

export function useProjection(origin, subscribe) {
  const [view, setView] = useState({ phase: "loading" });
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const seq = useRef(0);
  const reload = useCallback(async () => {
    const id = ++seq.current;
    try {
      const response = await fetch(origin + "/snapshot");
      if (id !== seq.current) return;
      if (response.status === 403) {
        setView({ phase: "denied" });
        return;
      }
      if (!response.ok) throw Error("unavailable");
      const next = await response.json();
      if (id === seq.current) setView(next);
    } catch {
      if (id === seq.current) setView({ phase: "offline" });
    }
  }, [origin]);

  useEffect(() => {
    const stop = subscribe(reload);
    return () => {
      ++seq.current;
      stop();
    };
  }, [reload, subscribe]);

  async function answer(decision) {
    if (view.phase !== "waiting" || busy) return;
    setBusy(true);
    setNotice("");
    try {
      const response = await fetch(origin + "/answer", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ decision, expectedRevision: view.revision }),
      });
      if (response.status === 409) setNotice("操作已变更，请核对最新状态。");
      else if (!response.ok && response.status !== 403) throw Error("unavailable");
    } catch {
      setNotice("未收到确认，请核对最新状态。");
    } finally {
      await reload();
      setBusy(false);
    }
  }
  return { view, answer, notice, busy, reload };
}
