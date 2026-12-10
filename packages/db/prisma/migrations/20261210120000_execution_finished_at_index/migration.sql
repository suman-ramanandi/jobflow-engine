-- The dashboard throughput and latency charts filter executions by finishedAt.
CREATE INDEX "JobExecution_organizationId_finishedAt_idx" ON "JobExecution"("organizationId", "finishedAt");
