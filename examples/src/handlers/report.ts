import { JobFlowClient } from '@jobflow/sdk';
import type { JobHandler } from '@jobflow/worker';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

export interface DailyReportPayload {
  /** Hours to look back. Defaults to 24. */
  windowHours?: number;
}

/**
 * Builds a summary of the last day's jobs for the application whose API key the
 * worker holds, and writes it as JSON. Meant to be run from a cron schedule.
 */
export const dailyReport: JobHandler<DailyReportPayload> = async ({ id, payload, log }) => {
  const client = new JobFlowClient();
  const since = Date.now() - (payload.windowHours ?? 24) * 3_600_000;

  const byStatus: Record<string, number> = {};
  const failuresByName: Record<string, number> = {};
  let scanned = 0;
  for await (const job of client.jobs.iterate({ limit: 200 })) {
    if (Date.parse(job.createdAt) < since) break;
    scanned++;
    byStatus[job.status] = (byStatus[job.status] ?? 0) + 1;
    if (job.status === 'FAILED') failuresByName[job.name] = (failuresByName[job.name] ?? 0) + 1;
  }
  const deadLetter = await client.deadLetter.list({ limit: 1 });

  const report = {
    generatedAt: new Date().toISOString(),
    windowStart: new Date(since).toISOString(),
    jobs: scanned,
    byStatus,
    failuresByName,
    deadLetterHasItems: deadLetter.data.length > 0,
  };

  const dir = process.env.REPORT_DIR ?? '/tmp/jobflow-reports';
  await mkdir(dir, { recursive: true });
  const file = join(dir, `report-${id}.json`);
  await writeFile(file, JSON.stringify(report, null, 2));
  log.info({ file, jobs: scanned }, 'Report written');
  return { file, ...report };
};
