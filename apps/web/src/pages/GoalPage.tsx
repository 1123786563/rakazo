import { useLingui } from "@lingui/react/macro";
import { followStream } from "@rakazo/core";
import { goalDetailLines } from "@rakazo/i18n/goal-detail";
import { buttonVariants } from "@rakazo/ui-web";
import { useQuery } from "@tanstack/react-query";
import { ChevronLeft } from "lucide-react";
import { useEffect, useSyncExternalStore } from "react";
import { Link, useLocation } from "react-router-dom";
import { PageLoading } from "../components/PageLoading";
import { WindowChrome } from "../components/WindowChrome";
import { goalFromPath } from "../lib/auth/sign-in-next";
import { useSpaceQueries } from "../lib/query/query";

import { SPACE_SELECTED_EVENT, selectedSpaceId } from "../lib/query/rpc";

function subscribeSpace(changed: () => void) {
  window.addEventListener(SPACE_SELECTED_EVENT, changed);
  window.addEventListener("storage", changed);
  return () => {
    window.removeEventListener(SPACE_SELECTED_EVENT, changed);
    window.removeEventListener("storage", changed);
  };
}

export default function GoalPage() {
  const { t } = useLingui();
  const { pathname, search, hash } = useLocation();
  const goalId = !search && !hash ? goalFromPath(pathname) : null;
  const space = useSyncExternalStore(subscribeSpace, selectedSpaceId);
  const queries = useSpaceQueries(space);
  const { data, isPending, isError, refetch } = useQuery({
    ...queries.goals.get.queryOptions({ input: { goalId: goalId ?? "" } }),
    enabled: !!goalId,
    refetchOnWindowFocus: "always",
    gcTime: 0,
    retry: false,
  });
  useEffect(() => {
    if (!goalId || isPending) return;
    return followStream(
      (signal) =>
        queries.notifications.subscribe.call(
          { capabilities: { version: 1, goals: true } },
          { signal },
        ),
      (frame) => {
        if (frame.type === "goals") void refetch();
      },
    );
  }, [goalId, isPending, queries, refetch]);
  const goal = goalId && !isError && data && "id" in data && data.id === goalId ? data : null;
  return (
    <div className="flex h-dvh flex-col bg-background text-foreground">
      <WindowChrome />
      <header className="flex items-center gap-3 border-b px-4 py-3">
        <Link
          to="/app"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
          aria-label={t`Back`}
        >
          <ChevronLeft />
        </Link>
        <h1 className="truncate font-medium">{goal?.title ?? t`Goal`}</h1>
      </header>
      {goalId && isPending ? (
        <PageLoading />
      ) : (
        <main className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-3 overflow-y-auto p-4">
          {goal ? (
            goalDetailLines(goal).map((line) => (
              <p key={line} className="text-body wrap-anywhere">
                {line}
              </p>
            ))
          ) : (
            <p
              role="alert"
              className="text-body text-muted-foreground"
            >{t`This goal isn't available.`}</p>
          )}
        </main>
      )}
    </div>
  );
}
