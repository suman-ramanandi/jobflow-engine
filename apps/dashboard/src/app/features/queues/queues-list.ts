import { Component, DestroyRef, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { EventsService } from '../../core/events.service';
import { PercentPipe } from '../../core/format';
import type { Queue } from '../../core/models';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

@Component({
  selector: 'app-queues-list',
  imports: [RouterLink, StateView, StatusBadge, PercentPipe],
  template: `
    <div class="mb-6">
      <h1 class="page-title">Queues</h1>
      <p class="muted text-sm">Create queues from an application's page.</p>
    </div>
    <div class="card overflow-hidden">
      <app-state
        [loading]="loading() && !queues().length"
        [error]="error()"
        [empty]="!loading() && !error() && !queues().length"
        emptyTitle="No queues yet"
        emptyHint="Open an application and add a queue to it."
        (retry)="load()"
      >
        <a routerLink="/applications" class="btn-secondary mt-3">Go to applications</a>
      </app-state>
      @if (queues().length) {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th>Queue</th>
                <th>State</th>
                <th>Health</th>
                <th>Waiting</th>
                <th>Active</th>
                <th>Delayed</th>
                <th>Failed</th>
                <th>Failure rate (15m)</th>
                <th>Workers</th>
              </tr>
            </thead>
            <tbody>
              @for (q of queues(); track q.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/queues', q.id]" class="font-medium hover:underline">{{
                      q.name
                    }}</a>
                    <p class="muted text-xs">{{ q.application?.name }}</p>
                  </td>
                  <td><app-status [value]="q.status ?? 'active'" /></td>
                  <td>
                    <app-status
                      [value]="q.health ?? 'healthy'"
                      [attr.title]="q.reasons?.join('; ')"
                    />
                  </td>
                  <td class="tabular-nums">{{ q.stats?.counts?.WAITING ?? 0 }}</td>
                  <td class="tabular-nums">{{ q.stats?.counts?.ACTIVE ?? 0 }}</td>
                  <td class="tabular-nums">{{ q.stats?.counts?.DELAYED ?? 0 }}</td>
                  <td class="tabular-nums">{{ q.stats?.counts?.FAILED ?? 0 }}</td>
                  <td class="tabular-nums">{{ q.stats?.recent?.failureRate ?? 0 | percent }}</td>
                  <td class="tabular-nums">{{ q.stats?.workersOnline ?? 0 }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class QueuesList {
  private readonly api = inject(Api);
  protected readonly queues = signal<Queue[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);

  constructor() {
    void this.load();
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(EventsService).on(['job.', 'queue.', 'worker.'], () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void this.load();
      }, 2000);
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(timer));
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.queues.set(await this.api.get<Queue[]>('/queues'));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }
}
