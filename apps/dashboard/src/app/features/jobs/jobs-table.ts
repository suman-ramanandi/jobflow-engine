import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { EventsService } from '../../core/events.service';
import { DurationPipe, RelativeTimePipe } from '../../core/format';
import type { JobStatus, JobSummary } from '../../core/models';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

export interface JobFilters {
  status?: JobStatus[];
  queueId?: string;
  applicationId?: string;
  scheduleId?: string;
  search?: string;
  name?: string;
}

/** Cursor-paged job list that refreshes itself when live job events arrive. */
@Component({
  selector: 'app-jobs-table',
  imports: [RouterLink, StateView, StatusBadge, RelativeTimePipe, DurationPipe],
  template: `
    <app-state
      [loading]="loading() && jobs().length === 0"
      [error]="error()"
      [empty]="!loading() && !error() && jobs().length === 0"
      emptyTitle="No jobs match"
      emptyHint="Submit a job through the API or SDK, or loosen the filters."
      (retry)="reload()"
    />
    @if (jobs().length) {
      <div class="overflow-x-auto">
        <table class="table">
          <thead>
            <tr>
              <th>Job</th>
              @if (!filters().queueId) {
                <th>Queue</th>
              }
              <th>Status</th>
              <th>Attempts</th>
              <th>Duration</th>
              <th>Created</th>
            </tr>
          </thead>
          <tbody>
            @for (job of jobs(); track job.id) {
              <tr>
                <td class="max-w-xs">
                  <a [routerLink]="['/jobs', job.id]" class="font-medium hover:underline">{{
                    job.name
                  }}</a>
                  <p class="muted truncate font-mono text-xs">{{ job.id }}</p>
                  @if (job.errorMessage && job.status !== 'COMPLETED') {
                    <p
                      class="truncate text-xs text-red-600 dark:text-red-400"
                      [title]="job.errorMessage"
                    >
                      {{ job.errorMessage }}
                    </p>
                  }
                </td>
                @if (!filters().queueId) {
                  <td>
                    <a [routerLink]="['/queues', job.queueId]" class="hover:underline">{{
                      job.queue?.name
                    }}</a>
                  </td>
                }
                <td><app-status [value]="job.status" /></td>
                <td class="tabular-nums">{{ job.attempts }} / {{ job.maxAttempts }}</td>
                <td class="tabular-nums">{{ job.durationMs | duration }}</td>
                <td class="muted whitespace-nowrap">{{ job.createdAt | relative }}</td>
              </tr>
            }
          </tbody>
        </table>
      </div>
      @if (nextCursor()) {
        <div class="border-t border-zinc-200 p-3 text-center dark:border-zinc-800">
          <button class="btn-secondary" (click)="loadMore()" [disabled]="loading()">
            Load more
          </button>
        </div>
      }
    }
  `,
})
export class JobsTable {
  readonly filters = input<JobFilters>({});
  readonly pageSize = input(50);

  private readonly api = inject(Api);
  protected readonly jobs = signal<JobSummary[]>([]);
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private refreshTimer?: ReturnType<typeof setTimeout>;

  constructor() {
    effect(() => {
      this.filters();
      untracked(() => void this.reload());
    });
    inject(EventsService).on(['job.'], (event) => {
      const queueId = this.filters().queueId;
      if (queueId && event.data.queueId !== queueId) return;
      this.scheduleRefresh();
    });
    inject(DestroyRef).onDestroy(() => clearTimeout(this.refreshTimer));
  }

  async reload(): Promise<void> {
    await this.fetch(undefined, true);
  }

  protected async loadMore(): Promise<void> {
    await this.fetch(this.nextCursor() ?? undefined, false);
  }

  private async fetch(cursor: string | undefined, replace: boolean): Promise<void> {
    this.loading.set(true);
    try {
      const f = this.filters();
      const page = await this.api.page<JobSummary>('/jobs', {
        ...f,
        status: f.status,
        limit:
          replace && this.jobs().length > this.pageSize() ? this.jobs().length : this.pageSize(),
        cursor,
      });
      this.jobs.update((list) => (replace ? page.data : [...list, ...page.data]));
      this.nextCursor.set(page.meta.nextCursor);
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  /** Coalesce bursts of events into one refresh of the rows already on screen. */
  private scheduleRefresh(): void {
    if (this.refreshTimer) return;
    this.refreshTimer = setTimeout(() => {
      this.refreshTimer = undefined;
      void this.reload();
    }, 1000);
  }
}
