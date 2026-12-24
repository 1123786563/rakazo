-- Additive: the previous release ignores the new plan, step, inbox and delivery tables.
-- CreateTable
CREATE TABLE "agent_plans" (
    "taskId" TEXT NOT NULL,
    "spaceId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "revision" INTEGER NOT NULL DEFAULT 1,
    "phase" TEXT NOT NULL,
    "budget" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "agent_plans_pkey" PRIMARY KEY ("taskId")
);
-- CreateTable
CREATE TABLE "agent_steps" (
    "taskId" TEXT NOT NULL,
    "revision" INTEGER NOT NULL,
    "key" TEXT NOT NULL,
    "requires" TEXT[],
    "objective" TEXT NOT NULL,
    "childRunId" TEXT,
    "state" TEXT NOT NULL,
    "sourceDigest" TEXT NOT NULL,
    "outputRefs" TEXT[],
    CONSTRAINT "agent_steps_pkey" PRIMARY KEY ("taskId","revision","key")
);
-- CreateTable
CREATE TABLE "agent_inboxes" (
    "spaceId" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "sourceKey" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "eventRef" TEXT NOT NULL,
    "receivedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "appliedAt" TIMESTAMP(3),
    CONSTRAINT "agent_inboxes_pkey" PRIMARY KEY ("spaceId","source","sourceKey")
);
-- CreateTable
CREATE TABLE "agent_deliveries" (
    "spaceId" TEXT NOT NULL,
    "recipient" TEXT NOT NULL,
    "channel" TEXT NOT NULL,
    "semanticKey" TEXT NOT NULL,
    "taskId" TEXT NOT NULL,
    "artifactRef" TEXT,
    "status" TEXT NOT NULL,
    "nextAt" TIMESTAMP(3) NOT NULL,
    "fence" INTEGER NOT NULL DEFAULT 0,
    "leaseUntil" TIMESTAMP(3),
    "receipt" TEXT,
    CONSTRAINT "agent_deliveries_pkey" PRIMARY KEY ("spaceId","recipient","channel","semanticKey")
);
-- CreateIndex
CREATE INDEX "agent_plans_spaceId_phase_updatedAt_idx" ON "agent_plans"("spaceId", "phase", "updatedAt");
-- CreateIndex
CREATE UNIQUE INDEX "agent_steps_childRunId_key" ON "agent_steps"("childRunId");
-- CreateIndex
CREATE INDEX "agent_steps_taskId_revision_state_idx" ON "agent_steps"("taskId", "revision", "state");
-- CreateIndex
CREATE INDEX "agent_inboxes_taskId_appliedAt_receivedAt_idx" ON "agent_inboxes"("taskId", "appliedAt", "receivedAt");
-- CreateIndex
CREATE INDEX "agent_deliveries_status_nextAt_idx" ON "agent_deliveries"("status", "nextAt");
-- AddForeignKey
ALTER TABLE "agent_steps" ADD CONSTRAINT "agent_steps_taskId_fkey" FOREIGN KEY ("taskId") REFERENCES "agent_plans"("taskId") ON DELETE CASCADE ON UPDATE CASCADE;

-- Row-level security: space-scoped tables get a tenant policy next to the system bypass.
ALTER TABLE "agent_plans" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_plans_tenant" ON "agent_plans"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "agent_plans_system" ON "agent_plans"
    USING ((SELECT app_rls_bypass()));

ALTER TABLE "agent_steps" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_steps_tenant" ON "agent_steps"
    USING (EXISTS (
      SELECT 1 FROM "agent_plans" p
      WHERE p."taskId" = "agent_steps"."taskId"
        AND p."spaceId" = NULLIF(current_setting('app.space_id', true), '')
    ));
CREATE POLICY "agent_steps_system" ON "agent_steps"
    USING ((SELECT app_rls_bypass()));

ALTER TABLE "agent_inboxes" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_inboxes_tenant" ON "agent_inboxes"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "agent_inboxes_system" ON "agent_inboxes"
    USING ((SELECT app_rls_bypass()));

ALTER TABLE "agent_deliveries" ENABLE ROW LEVEL SECURITY;
CREATE POLICY "agent_deliveries_tenant" ON "agent_deliveries"
    USING ("spaceId" = NULLIF(current_setting('app.space_id', true), ''));
CREATE POLICY "agent_deliveries_system" ON "agent_deliveries"
    USING ((SELECT app_rls_bypass()));
