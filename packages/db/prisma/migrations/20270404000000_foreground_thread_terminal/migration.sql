-- Keep the prior index available to readers from the previous release.
CREATE INDEX CONCURRENTLY "runs_thread_terminal_foreground_idx"
ON "runs" ("threadId", COALESCE("completedAt", "createdAt") DESC, "createdAt" DESC, id DESC)
WHERE status IN ('failed', 'completed', 'cancelled')
  AND trigger NOT IN ('bot_message', 'tickets', 'goal');
