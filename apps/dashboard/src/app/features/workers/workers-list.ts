import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { EventsService } from '../../core/events.service';
import { NumberPipe, RelativeTimePipe } from '../../core/format';
import type { Worker } from '../../core/models';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

@Component({
  selector: 'app-workers-list',
  imports: [RouterLink, StateView, StatusBadge, RelativeTimePipe, NumberPipe],
  template: `
    <div class="mb-6 flex items-center gap-3">
      <div>
        <h1 class="page-title">Workers</h1>
        <p class="muted text-sm">
          Processes running job handlers. They register themselves on start.
        </p>
      </div>
      <label class="muted ml-auto flex items-center gap-2 text-sm">
        <input type="checkbox" [checked]="showOffline()" (change)="toggleOffline()" /> Show offline
      </label>
    </div>
    <div class="card overflow-hidden">
      <app-state
        [loading]="loading() && !workers().length"
        [error]="error()"
        [empty]="!loading() && !error() && !workers().length"
        emptyTitle="No workers"
        emptyHint="Start a worker process (pnpm dev:worker or the worker container) and it will appear here."
        (retry)="load()"
      />
      @if (workers().length) {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th>Worker</th>
                <th>Status</th>
                <th>Busy</th>
                <th>Processed</th>
                <th>Failed</th>
                <th>CPU</th>
                <th>Memory</th>
                <th>Heartbeat</th>
              </tr>
            </thead>
            <tbody>
              @for (w of workers(); track w.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/workers', w.id]" class="font-medium hover:underline">{{
                      w.name
                    }}</a>
                    <p class="muted text-xs">
                      {{ w.shared ? 'shared capacity' : w.hostname + ' · pid ' + w.pid }} ·
                      {{ w.queueIds.length ? w.queueIds.length + ' queue(s)' : 'all queues' }}
                    </p>
                  </td>
                  <td><app-status [value]="w.status" /></td>
                  <td class="min-w-32">
                    <div class="flex items-center gap-2">
                      <div
                        class="h-1.5 flex-1 overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800"
                      >
                        <div
                          class="h-full rounded-full bg-indigo-500"
                          [style.width.%]="w.utilization * 100"
                        ></div>
                      </div>
                      <span class="w-14 text-right text-xs tabular-nums"
                        >{{ w.activeJobs }}/{{ w.concurrency }}</span
                      >
                    </div>
                  </td>
                  <td class="tabular-nums">{{ w.processedCount | num }}</td>
                  <td class="tabular-nums">{{ w.failedCount | num }}</td>
                  <td class="tabular-nums">
                    {{ w.cpuPercent === null ? '—' : (w.cpuPercent | num: 1) + '%' }}
                  </td>
                  <td class="tabular-nums">
                    {{ w.memoryRssMb === null ? '—' : (w.memoryRssMb | num) + ' MB' }}
                  </td>
                  <td class="muted whitespace-nowrap">{{ w.lastHeartbeatAt | relative }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class WorkersList {
  private readonly api = inject(Api);
  protected readonly workers = signal<Worker[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly showOffline = signal(false);

  constructor() {
    void this.load();
    inject(EventsService).on(['worker.'], () => void this.load());
    // Heartbeats aren't pushed as events, so poll for fresh CPU/memory/busy numbers.
    const timer = setInterval(() => void this.load(), 5000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  protected toggleOffline(): void {
    this.showOffline.update((v) => !v);
    void this.load();
  }

  async load(): Promise<void> {
    try {
      const all = await this.api.get<Worker[]>('/workers');
      this.workers.set(this.showOffline() ? all : all.filter((w) => w.status !== 'OFFLINE'));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
