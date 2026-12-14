import { DatePipe } from '@angular/common';
import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { DurationPipe, NumberPipe, PercentPipe, RelativeTimePipe } from '../../core/format';
import type { WorkerDetail as Worker } from '../../core/models';
import { StatCard } from '../../shared/stat-card';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

@Component({
  selector: 'app-worker-detail',
  imports: [
    RouterLink,
    StateView,
    StatusBadge,
    StatCard,
    DatePipe,
    RelativeTimePipe,
    DurationPipe,
    PercentPipe,
    NumberPipe,
  ],
  template: `
    <a routerLink="/workers" class="muted text-sm hover:underline">← Workers</a>
    <app-state
      [loading]="loading() && !worker()"
      [error]="worker() ? null : error()"
      (retry)="load()"
    />

    @if (worker(); as w) {
      <div class="mt-2 mb-6 flex items-center gap-2">
        <h1 class="page-title">{{ w.name }}</h1>
        <app-status [value]="w.status" />
      </div>

      <div class="grid grid-cols-2 gap-3 md:grid-cols-3 lg:grid-cols-6">
        <app-stat
          label="Busy"
          [value]="w.activeJobs + ' / ' + w.concurrency"
          [hint]="(w.utilization | percent) + (w.shared ? ' of slots, your jobs' : ' of slots')"
        />
        <app-stat label="Processed" [value]="w.processedCount | num" />
        <app-stat label="Failed attempts" [value]="w.failedCount | num" />
        <app-stat
          label="CPU"
          [value]="w.cpuPercent === null ? '—' : (w.cpuPercent | num: 1) + '%'"
        />
        <app-stat
          label="Memory (RSS)"
          [value]="w.memoryRssMb === null ? '—' : (w.memoryRssMb | num) + ' MB'"
        />
        <app-stat label="Last heartbeat" [value]="w.lastHeartbeatAt | relative" />
      </div>

      <section class="card mt-4 grid gap-x-8 gap-y-2 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        @if (!w.shared) {
          <div>
            <span class="muted">Host</span> <span class="float-right">{{ w.hostname }}</span>
          </div>
          <div>
            <span class="muted">PID</span> <span class="float-right tabular-nums">{{ w.pid }}</span>
          </div>
        }
        <div>
          <span class="muted">Version</span> <span class="float-right">{{ w.version }}</span>
        </div>
        <div>
          <span class="muted">Started</span>
          <span class="float-right" [title]="w.startedAt | date: 'medium'">{{
            w.startedAt | relative
          }}</span>
        </div>
        <div>
          <span class="muted">Scope</span>
          <span class="float-right">{{ w.organizationId ? 'this organization' : 'shared' }}</span>
        </div>
        <div>
          <span class="muted">Queues</span>
          <span class="float-right">{{ w.queueIds.length || 'all' }}</span>
        </div>
        @if (w.stoppedAt) {
          <div>
            <span class="muted">Stopped</span>
            <span class="float-right">{{ w.stoppedAt | relative }}</span>
          </div>
        }
        <div class="sm:col-span-2 lg:col-span-3">
          <span class="muted">ID</span>
          <code class="float-right font-mono text-xs">{{ w.id }}</code>
        </div>
      </section>

      <section class="card mt-4">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Running now
        </h2>
        @if (w.currentJobs.length) {
          <table class="table">
            <thead>
              <tr>
                <th>Job</th>
                <th>Queue</th>
                <th>Attempt</th>
                <th>Running for</th>
              </tr>
            </thead>
            <tbody>
              @for (job of w.currentJobs; track job.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/jobs', job.id]" class="font-medium hover:underline">{{
                      job.name
                    }}</a>
                  </td>
                  <td>{{ job.queue.name }}</td>
                  <td class="tabular-nums">{{ job.attempts }}</td>
                  <td class="muted">{{ job.startedAt | relative }}</td>
                </tr>
              }
            </tbody>
          </table>
        } @else {
          <p class="muted px-4 py-6 text-center text-sm">Idle.</p>
        }
      </section>

      <section class="card mt-4">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Recent attempts
        </h2>
        @if (w.recentExecutions.length) {
          <div class="overflow-x-auto">
            <table class="table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Attempt</th>
                  <th>Status</th>
                  <th>Started</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                @for (e of w.recentExecutions; track e.id) {
                  <tr>
                    <td>
                      <a [routerLink]="['/jobs', e.jobId]" class="font-medium hover:underline">{{
                        e.job.name
                      }}</a>
                    </td>
                    <td class="tabular-nums">{{ e.attempt }}</td>
                    <td><app-status [value]="e.status" /></td>
                    <td class="muted">{{ e.startedAt | relative }}</td>
                    <td class="tabular-nums">{{ e.durationMs | duration }}</td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="muted px-4 py-6 text-center text-sm">
            No attempts recorded for your organization.
          </p>
        }
      </section>
    }
  `,
})
export class WorkerDetail {
  readonly id = input.required<string>();
  private readonly api = inject(Api);
  protected readonly worker = signal<Worker | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    const timer = setInterval(() => void this.load(), 5000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      this.worker.set(await this.api.get<Worker>(`/workers/${this.id()}`));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
