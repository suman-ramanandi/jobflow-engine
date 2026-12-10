import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { EventsService } from '../../core/events.service';
import { RelativeTimePipe } from '../../core/format';
import type { JobSummary, Queue } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { StateView } from '../../shared/state';

interface ReasonCount {
  reason: string | null;
  count: number;
}

const REASON_LABELS: Record<string, string> = {
  max_attempts_exceeded: 'Out of attempts',
  permanent_error: 'Permanent error',
  stalled_too_often: 'Stalled too often',
  unknown_job: 'No handler',
};

@Component({
  selector: 'app-dead-letter',
  imports: [FormsModule, RouterLink, StateView, RelativeTimePipe],
  template: `
    <div class="mb-6 flex flex-wrap items-center gap-3">
      <div>
        <h1 class="page-title">Dead letter queue</h1>
        <p class="muted text-sm">
          Jobs that ran out of attempts or failed permanently. Payload and history are kept.
        </p>
      </div>
      @if (auth.can('DEVELOPER')) {
        <div class="ml-auto flex gap-2">
          @if (selected().size) {
            <button class="btn-primary" (click)="retrySelected()">
              Retry {{ selected().size }} selected
            </button>
          }
          <button class="btn-secondary" [disabled]="!jobs().length" (click)="retryAll()">
            Retry all{{ queueId ? ' in queue' : '' }}
          </button>
        </div>
      }
    </div>

    @if (reasons().length) {
      <div class="mb-4 flex flex-wrap gap-2">
        <button
          class="rounded-full px-3 py-1 text-xs ring-1 ring-zinc-300 dark:ring-zinc-700"
          [class.bg-zinc-900]="!reason"
          [class.text-white]="!reason"
          (click)="setReason('')"
        >
          All · {{ total() }}
        </button>
        @for (r of reasons(); track r.reason) {
          <button
            class="rounded-full px-3 py-1 text-xs ring-1 ring-zinc-300 dark:ring-zinc-700"
            [class.bg-zinc-900]="reason === r.reason"
            [class.text-white]="reason === r.reason"
            (click)="setReason(r.reason ?? '')"
          >
            {{ label(r.reason) }} · {{ r.count }}
          </button>
        }
      </div>
    }

    <div class="card overflow-hidden">
      <div class="flex flex-wrap gap-2 border-b border-zinc-200 p-3 dark:border-zinc-800">
        <input
          class="input max-w-xs"
          placeholder="Search name or error"
          [(ngModel)]="search"
          (keyup.enter)="reload()"
        />
        <select class="input max-w-xs" [(ngModel)]="queueId" (ngModelChange)="reload()">
          <option value="">All queues</option>
          @for (q of queues(); track q.id) {
            <option [value]="q.id">{{ q.name }}</option>
          }
        </select>
      </div>

      <app-state
        [loading]="loading() && !jobs().length"
        [error]="error()"
        [empty]="!loading() && !error() && !jobs().length"
        emptyTitle="Nothing in the dead letter queue"
        emptyHint="Jobs land here when they exhaust their retries or throw a permanent error."
        (retry)="reload()"
      />

      @if (jobs().length) {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th class="w-8">
                  <input
                    type="checkbox"
                    [checked]="allSelected()"
                    (change)="toggleAll()"
                    aria-label="Select all"
                  />
                </th>
                <th>Job</th>
                <th>Queue</th>
                <th>Reason</th>
                <th>Attempts</th>
                <th>Last error</th>
                <th>Dead since</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (job of jobs(); track job.id) {
                <tr>
                  <td>
                    <input
                      type="checkbox"
                      [checked]="selected().has(job.id)"
                      (change)="toggle(job.id)"
                      [attr.aria-label]="'Select ' + job.name"
                    />
                  </td>
                  <td>
                    <a [routerLink]="['/jobs', job.id]" class="font-medium hover:underline">{{
                      job.name
                    }}</a>
                    <p class="muted font-mono text-xs">{{ job.id.slice(0, 8) }}</p>
                  </td>
                  <td>{{ job.queue?.name }}</td>
                  <td class="text-xs">{{ label(job.deadLetterReason) }}</td>
                  <td class="tabular-nums">{{ job.attempts }}/{{ job.maxAttempts }}</td>
                  <td
                    class="max-w-sm truncate text-xs text-red-600 dark:text-red-400"
                    [title]="job.errorMessage ?? ''"
                  >
                    {{ job.errorMessage }}
                  </td>
                  <td class="muted whitespace-nowrap">{{ job.deadLetteredAt | relative }}</td>
                  <td class="text-right">
                    @if (auth.can('DEVELOPER')) {
                      <button class="btn-ghost text-xs" (click)="retryOne(job)">Retry</button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
        @if (nextCursor()) {
          <div class="border-t border-zinc-200 p-3 text-center dark:border-zinc-800">
            <button class="btn-ghost text-sm" (click)="loadMore()">Load more</button>
          </div>
        }
      }
    </div>
  `,
})
export class DeadLetter {
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  protected readonly auth = inject(AuthService);
  protected readonly jobs = signal<JobSummary[]>([]);
  protected readonly reasons = signal<ReasonCount[]>([]);
  protected readonly queues = signal<Queue[]>([]);
  protected readonly selected = signal(new Set<string>());
  protected readonly nextCursor = signal<string | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly total = computed(() => this.reasons().reduce((sum, r) => sum + r.count, 0));
  protected readonly allSelected = computed(
    () => this.jobs().length > 0 && this.jobs().every((j) => this.selected().has(j.id)),
  );

  protected search = '';
  protected queueId = '';
  protected reason = '';

  constructor() {
    void this.reload();
    this.api.get<Queue[]>('/queues').then(
      (q) => this.queues.set(q),
      () => undefined,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(EventsService).on(['job.dead_lettered'], () => {
      timer ??= setTimeout(() => {
        timer = undefined;
        void this.reload();
      }, 1000);
    });
  }

  protected label(reason: string | null): string {
    return reason ? (REASON_LABELS[reason] ?? reason) : 'Unknown';
  }

  protected setReason(reason: string): void {
    this.reason = reason;
    void this.reload();
  }

  async reload(): Promise<void> {
    this.selected.set(new Set());
    this.loading.set(true);
    try {
      const [page, reasons] = await Promise.all([
        this.api.page<JobSummary>('/dead-letter', this.params()),
        this.api.get<ReasonCount[]>('/dead-letter/reasons'),
      ]);
      this.jobs.set(page.data);
      this.nextCursor.set(page.meta.nextCursor);
      this.reasons.set(reasons);
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async loadMore(): Promise<void> {
    try {
      const page = await this.api.page<JobSummary>('/dead-letter', {
        ...this.params(),
        cursor: this.nextCursor(),
      });
      this.jobs.update((jobs) => [...jobs, ...page.data]);
      this.nextCursor.set(page.meta.nextCursor);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected toggle(id: string): void {
    this.selected.update((set) => {
      const next = new Set(set);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  }

  protected toggleAll(): void {
    this.selected.set(this.allSelected() ? new Set() : new Set(this.jobs().map((j) => j.id)));
  }

  protected async retryOne(job: JobSummary): Promise<void> {
    try {
      await this.api.post(`/dead-letter/${job.id}/retry`);
      this.ui.toast(`Requeued ${job.name}`);
      await this.reload();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async retrySelected(): Promise<void> {
    await this.bulkRetry({ jobIds: [...this.selected()] });
  }

  protected async retryAll(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Retry dead-lettered jobs?',
      message: this.queueId
        ? 'Every dead-lettered job in this queue goes back to waiting with a fresh set of attempts (up to 1,000 per click).'
        : 'Every dead-lettered job goes back to waiting with a fresh set of attempts (up to 1,000 per click).',
      confirmLabel: 'Retry all',
    });
    if (ok) await this.bulkRetry({ ...(this.queueId && { queueId: this.queueId }), limit: 1000 });
  }

  private async bulkRetry(body: Record<string, unknown>): Promise<void> {
    try {
      const result = await this.api.post<{ retried: number; requested: number }>(
        '/dead-letter/bulk-retry',
        body,
      );
      this.ui.toast(`Requeued ${result.retried} of ${result.requested} job(s)`);
      await this.reload();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  private params() {
    return { queueId: this.queueId, reason: this.reason, search: this.search.trim(), limit: 50 };
  }
}
