-- The overview's wait-time figure reads jobs started inside the chart window.
CREATE INDEX "Job_organizationId_startedAt_idx" ON "Job"("organizationId", "startedAt");
