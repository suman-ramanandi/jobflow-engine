import type { PrismaClient, WorkerStatus } from '@jobflow/db';
import { recordEvent } from '@jobflow/shared';
import { cpus, hostname } from 'node:os';

export interface WorkerSnapshot {
  status: WorkerStatus;
  queueIds: string[];
  concurrency: number;
  activeJobs: number;
  processedCount: number;
  failedCount: number;
}

/** Keeps this process's row in the Worker table current. */
export class WorkerRegistry {
  private lastCpu = process.cpuUsage();
  private lastCpuAt = performance.now();

  constructor(
    private readonly prisma: PrismaClient,
    readonly id: string,
    private readonly name: string,
    private readonly organizationId: string | null,
    private readonly version: string,
  ) {}

  async register(snapshot: WorkerSnapshot): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.worker.create({
        data: {
          id: this.id,
          name: this.name,
          hostname: hostname(),
          pid: process.pid,
          version: this.version,
          organizationId: this.organizationId,
          ...snapshot,
          ...this.resourceUsage(),
        },
      });
      await recordEvent(tx, {
        type: 'worker.online',
        organizationId: this.organizationId,
        workerId: this.id,
        data: { workerId: this.id, name: this.name, hostname: hostname() },
      });
    });
  }

  async heartbeat(snapshot: WorkerSnapshot): Promise<void> {
    const previous = await this.prisma.worker.findUnique({
      where: { id: this.id },
      select: { status: true },
    });
    await this.prisma.$transaction(async (tx) => {
      await tx.worker.update({
        where: { id: this.id },
        data: {
          ...snapshot,
          ...this.resourceUsage(),
          lastHeartbeatAt: new Date(),
          stoppedAt: null,
        },
      });
      // The sweeper marked us offline (long pause, network split) but we're back.
      if (previous?.status === 'OFFLINE' && snapshot.status !== 'OFFLINE') {
        await recordEvent(tx, {
          type: 'worker.online',
          organizationId: this.organizationId,
          workerId: this.id,
          data: {
            workerId: this.id,
            name: this.name,
            hostname: hostname(),
            reason: 'heartbeat_resumed',
          },
        });
      }
    });
  }

  async deregister(snapshot: WorkerSnapshot, reason: string): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await tx.worker.update({
        where: { id: this.id },
        data: {
          ...snapshot,
          status: 'OFFLINE',
          activeJobs: 0,
          stoppedAt: new Date(),
          lastHeartbeatAt: new Date(),
        },
      });
      await recordEvent(tx, {
        type: 'worker.offline',
        organizationId: this.organizationId,
        workerId: this.id,
        data: { workerId: this.id, name: this.name, hostname: hostname(), reason },
      });
    });
  }

  private resourceUsage(): { cpuPercent: number; memoryRssMb: number } {
    const now = performance.now();
    const usage = process.cpuUsage(this.lastCpu);
    const elapsedMs = Math.max(1, now - this.lastCpuAt);
    this.lastCpu = process.cpuUsage();
    this.lastCpuAt = now;
    // Percent of one core; divide by core count so 100% means the whole machine.
    const cpuPercent =
      ((usage.user + usage.system) / 1000 / elapsedMs / Math.max(1, cpus().length)) * 100;
    return {
      cpuPercent: Math.round(cpuPercent * 10) / 10,
      memoryRssMb: Math.round((process.memoryUsage().rss / 1024 / 1024) * 10) / 10,
    };
  }
}
