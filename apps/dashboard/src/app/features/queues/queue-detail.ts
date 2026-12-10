import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { EventsService } from '../../core/events.service';
import { DurationPipe, PercentPipe, RelativeTimePipe } from '../../core/format';
import type { Queue } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { StatCard } from '../../shared/stat-card';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';
import { JobsTable } from '../jobs/jobs-table';
import { QueueForm } from './queue-form';

@Component({
  selector: 'app-queue-detail',
  imports: [
    RouterLink,
    StateView,
    StatusBadge,
    StatCard,
    JobsTable,
    QueueForm,
    PercentPipe,
    DurationPipe,
    RelativeTimePipe,
  ],
  template: `
    <a routerLink="/queues" class="muted text-sm hover:underline">← Queues</a>
    <app-state
      [loading]="loading() && !queue()"
      [error]="queue() ? null : error()"
      (retry)="load()"
    />

    @if (queue(); as q) {
      <div class="mt-2 mb-6 flex flex-wrap items-start gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h1 class="page-title">{{ q.name }}</h1>
            <app-status [value]="q.status ?? 'active'" />
            <app-status [value]="q.health ?? 'healthy'" />
          </div>
          <p class="muted text-sm">
            <a [routerLink]="['/applications', q.applicationId]" class="hover:underline">{{
              q.application?.name
            }}</a>
            · <code class="font-mono text-xs">{{ q.id }}</code>
          </p>
        </div>
        @if (auth.can('DEVELOPER')) {
          <div class="ml-auto flex gap-2">
            @if (q.isPaused) {
              <button class="btn-primary" (click)="setPaused(false)">Resume</button>
            } @else {
              <button class="btn-secondary" (click)="setPaused(true)">Pause</button>
            }
            <button class="btn-secondary" (click)="editing.set(!editing())">
              {{ editing() ? 'Close settings' : 'Settings' }}
            </button>
            @if (auth.can('ADMIN')) {
              <button class="btn-ghost text-red-600" (click)="remove()">Delete</button>
            }
          </div>
        }
      </div>

      @if (q.reasons?.length) {
        <div
          class="mb-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-800 dark:bg-amber-500/10"
        >
          @for (reason of q.reasons; track reason) {
            <p>{{ reason }}</p>
          }
        </div>
      }

      @if (editing()) {
        <section class="card mb-4 p-4">
          <app-queue-form [queue]="q" (saved)="saved($event)" (cancelled)="editing.set(false)" />
        </section>
      }

      <div class="grid grid-cols-2 gap-3 md:grid-cols-4 lg:grid-cols-8">
        <app-stat label="Waiting" [value]="q.stats?.counts?.WAITING ?? 0" />
        <app-stat
          label="Active"
          [value]="q.stats?.counts?.ACTIVE ?? 0"
          accent="text-sky-600 dark:text-sky-400"
        />
        <app-stat label="Delayed" [value]="q.stats?.counts?.DELAYED ?? 0" />
        <app-stat
          label="Retrying"
          [value]="q.stats?.counts?.RETRYING ?? 0"
          accent="text-amber-600 dark:text-amber-400"
        />
        <app-stat
          label="Completed"
          [value]="q.stats?.counts?.COMPLETED ?? 0"
          accent="text-emerald-600 dark:text-emerald-400"
        />
        <app-stat
          label="Failed"
          [value]="q.stats?.counts?.FAILED ?? 0"
          accent="text-red-600 dark:text-red-400"
        />
        <app-stat
          label="Failure rate (15m)"
          [value]="q.stats?.recent?.failureRate ?? 0 | percent"
        />
        <app-stat label="Workers online" [value]="q.stats?.workersOnline ?? 0" />
      </div>

      <section class="card mt-4 grid gap-x-8 gap-y-2 p-4 text-sm sm:grid-cols-2 lg:grid-cols-4">
        <div>
          <span class="muted">Concurrency</span>
          <span class="float-right tabular-nums">{{ q.concurrency }}</span>
        </div>
        <div>
          <span class="muted">Rate limit</span> <span class="float-right">{{ rateLimit() }}</span>
        </div>
        <div>
          <span class="muted">Max attempts</span>
          <span class="float-right tabular-nums">{{ q.defaultMaxAttempts }}</span>
        </div>
        <div>
          <span class="muted">Timeout</span>
          <span class="float-right">{{ q.defaultTimeoutMs | duration }}</span>
        </div>
        <div>
          <span class="muted">Backoff</span> <span class="float-right">{{ backoff() }}</span>
        </div>
        <div>
          <span class="muted">Jitter</span>
          <span class="float-right">±{{ q.backoffJitter | percent }}</span>
        </div>
        <div>
          <span class="muted">Keep completed</span>
          <span class="float-right">{{ q.completedRetentionDays }} days</span>
        </div>
        <div>
          <span class="muted">Keep failed</span>
          <span class="float-right">{{ q.failedRetentionDays }} days</span>
        </div>
        @if (q.stats?.oldestWaitingAt) {
          <div>
            <span class="muted">Oldest waiting</span>
            <span class="float-right">{{ q.stats?.oldestWaitingAt | relative }}</span>
          </div>
        }
        @if (q.broker) {
          <div class="sm:col-span-2 lg:col-span-3">
            <span class="muted">In Redis</span>
            <span class="float-right font-mono text-xs">
              @for (entry of brokerEntries(); track entry[0]) {
                {{ entry[0] }}={{ entry[1] }}&nbsp;
              }
            </span>
          </div>
        }
      </section>

      <section class="card mt-4 overflow-hidden">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Jobs
        </h2>
        <app-jobs-table [filters]="{ queueId: q.id }" [pageSize]="25" />
      </section>
    }
  `,
})
export class QueueDetail {
  readonly id = input.required<string>();
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly queue = signal<Queue | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly editing = signal(false);

  protected readonly brokerEntries = computed(() => Object.entries(this.queue()?.broker ?? {}));
  protected readonly rateLimit = computed(() => {
    const q = this.queue();
    return q?.rateLimitMax ? `${q.rateLimitMax} / ${q.rateLimitDurationMs} ms` : 'none';
  });
  protected readonly backoff = computed(() => {
    const q = this.queue();
    if (!q) return '';
    if (q.backoffType === 'CUSTOM') return `custom: ${q.backoffCustomDelaysMs.join(', ')} ms`;
    return `${q.backoffType.toLowerCase()} from ${q.backoffDelayMs} ms (max ${q.backoffMaxDelayMs} ms)`;
  });

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    inject(EventsService).on(['job.', 'queue.'], (event) => {
      if (event.data.queueId !== this.id()) return;
      timer ??= setTimeout(() => {
        timer = undefined;
        void this.load();
      }, 1500);
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.queue.set(await this.api.get<Queue>(`/queues/${this.id()}`));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async setPaused(paused: boolean): Promise<void> {
    try {
      await this.api.post(`/queues/${this.id()}/${paused ? 'pause' : 'resume'}`);
      this.ui.toast(
        paused ? 'Queue paused. Running jobs finish; no new jobs start.' : 'Queue resumed',
      );
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async saved(queue: Queue): Promise<void> {
    this.editing.set(false);
    this.ui.toast(`Saved ${queue.name}`);
    await this.load();
  }

  protected async remove(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Delete queue?',
      message:
        'All jobs, history and schedules for this queue are deleted. Running jobs must finish first.',
      confirmLabel: 'Delete queue',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/queues/${this.id()}`);
      this.ui.toast('Queue deleted');
      await this.router.navigateByUrl('/queues');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
