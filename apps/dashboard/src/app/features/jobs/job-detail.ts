import { DatePipe } from '@angular/common';
import { Component, computed, effect, inject, input, signal, untracked } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { EventsService } from '../../core/events.service';
import { DurationPipe, RelativeTimePipe } from '../../core/format';
import type { JobDetail as Job, JobStatus } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { JsonBlock } from '../../shared/json-block';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

const CANCELLABLE: JobStatus[] = ['WAITING', 'DELAYED', 'RETRYING', 'STALLED', 'ACTIVE'];
const FINISHED: JobStatus[] = ['COMPLETED', 'FAILED', 'CANCELLED'];

@Component({
  selector: 'app-job-detail',
  imports: [
    RouterLink,
    FormsModule,
    StateView,
    StatusBadge,
    JsonBlock,
    DatePipe,
    DurationPipe,
    RelativeTimePipe,
  ],
  template: `
    <a routerLink="/jobs" class="muted text-sm hover:underline">← Jobs</a>
    <app-state [loading]="loading() && !job()" [error]="job() ? null : error()" (retry)="load()" />

    @if (job(); as j) {
      <div class="mt-2 mb-6 flex flex-wrap items-start gap-3">
        <div class="min-w-0">
          <div class="flex items-center gap-2">
            <h1 class="page-title truncate">{{ j.name }}</h1>
            <app-status [value]="j.status" />
            @if (j.deadLetteredAt) {
              <app-status value="FAILED" text="dead letter" />
            }
          </div>
          <p class="muted font-mono text-xs">{{ j.id }}</p>
        </div>
        @if (auth.can('DEVELOPER')) {
          <div class="ml-auto flex flex-wrap gap-2">
            @if (j.status === 'FAILED' || j.status === 'CANCELLED') {
              <button class="btn-primary" (click)="act('retry')">Retry</button>
            }
            @if (finished()) {
              <button class="btn-secondary" (click)="act('replay')">Replay as new job</button>
            }
            @if (cancellable()) {
              <button class="btn-secondary" (click)="act('cancel')">Cancel</button>
            }
            @if (j.status !== 'ACTIVE') {
              <button class="btn-ghost text-red-600" (click)="remove()">Delete</button>
            }
          </div>
        }
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <section class="card p-4 lg:col-span-1">
          <h2 class="mb-3 text-sm font-semibold">Details</h2>
          <dl class="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-sm">
            <dt class="muted">Queue</dt>
            <dd>
              <a [routerLink]="['/queues', j.queueId]" class="hover:underline">{{
                j.queue.name
              }}</a>
            </dd>
            <dt class="muted">Application</dt>
            <dd>
              <a [routerLink]="['/applications', j.applicationId]" class="hover:underline">{{
                j.application.name
              }}</a>
            </dd>
            <dt class="muted">Attempts</dt>
            <dd class="tabular-nums">{{ j.attempts }} / {{ j.maxAttempts }}</dd>
            <dt class="muted">Priority</dt>
            <dd>
              @if (canChangePriority()) {
                <form class="flex gap-1" (ngSubmit)="changePriority()">
                  <input
                    class="input w-20 py-0.5"
                    type="number"
                    min="0"
                    max="100"
                    name="priority"
                    [(ngModel)]="priority"
                  />
                  <button class="btn-ghost px-2 py-0.5 text-xs" type="submit">Set</button>
                </form>
              } @else {
                {{ j.priority }}
              }
            </dd>
            <dt class="muted">Timeout</dt>
            <dd>{{ j.timeoutMs | duration }}</dd>
            <dt class="muted">Created</dt>
            <dd [title]="j.createdAt | date: 'medium'">{{ j.createdAt | relative }}</dd>
            @if (j.scheduledFor) {
              <dt class="muted">Runs at</dt>
              <dd [title]="j.scheduledFor | date: 'medium'">{{ j.scheduledFor | relative }}</dd>
            }
            @if (j.startedAt) {
              <dt class="muted">Started</dt>
              <dd [title]="j.startedAt | date: 'medium'">{{ j.startedAt | relative }}</dd>
            }
            @if (j.completedAt) {
              <dt class="muted">Completed</dt>
              <dd [title]="j.completedAt | date: 'medium'">{{ j.completedAt | relative }}</dd>
            }
            @if (j.failedAt) {
              <dt class="muted">Failed</dt>
              <dd [title]="j.failedAt | date: 'medium'">{{ j.failedAt | relative }}</dd>
            }
            <dt class="muted">Duration</dt>
            <dd>{{ j.durationMs | duration }}</dd>
            @if (j.workerId) {
              <dt class="muted">Worker</dt>
              <dd>
                <a
                  [routerLink]="['/workers', j.workerId]"
                  class="font-mono text-xs hover:underline"
                  >{{ j.workerId.slice(0, 8) }}</a
                >
              </dd>
            }
            @if (j.scheduleId) {
              <dt class="muted">Schedule</dt>
              <dd>
                <a [routerLink]="['/schedules', j.scheduleId]" class="hover:underline">view</a>
              </dd>
            }
            @if (j.replayOfId) {
              <dt class="muted">Replay of</dt>
              <dd>
                <a
                  [routerLink]="['/jobs', j.replayOfId]"
                  class="font-mono text-xs hover:underline"
                  >{{ j.replayOfId.slice(0, 8) }}</a
                >
              </dd>
            }
            @if (j.idempotencyKey) {
              <dt class="muted">Idempotency key</dt>
              <dd class="truncate font-mono text-xs">{{ j.idempotencyKey }}</dd>
            }
            @if (j.deadLetterReason) {
              <dt class="muted">DLQ reason</dt>
              <dd>
                <code class="text-xs">{{ j.deadLetterReason }}</code>
              </dd>
            }
          </dl>
        </section>

        <div class="space-y-4 lg:col-span-2">
          @if (j.errorMessage) {
            <section class="card border-red-200 p-4 dark:border-red-900">
              <h2 class="mb-2 text-sm font-semibold text-red-700 dark:text-red-400">Error</h2>
              <p class="mb-3 text-sm">{{ j.errorMessage }}</p>
              @if (j.errorStack) {
                <app-json [raw]="j.errorStack" />
              }
            </section>
          }
          <section class="card p-4">
            <h2 class="mb-3 text-sm font-semibold">Payload</h2>
            <app-json [value]="j.payload" />
          </section>
          @if (j.result !== null && j.result !== undefined) {
            <section class="card p-4">
              <h2 class="mb-3 text-sm font-semibold">Result</h2>
              <app-json [value]="j.result" />
            </section>
          }
        </div>
      </div>

      <section class="card mt-4">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Attempts
        </h2>
        @if (j.executions.length) {
          <div class="overflow-x-auto">
            <table class="table">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Status</th>
                  <th>Worker</th>
                  <th>Started</th>
                  <th>Duration</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                @for (e of j.executions; track e.id) {
                  <tr>
                    <td class="tabular-nums">{{ e.attempt }}</td>
                    <td><app-status [value]="e.status" /></td>
                    <td>
                      @if (e.workerId) {
                        <a
                          [routerLink]="['/workers', e.workerId]"
                          class="font-mono text-xs hover:underline"
                          >{{ e.workerId.slice(0, 8) }}</a
                        >
                      }
                    </td>
                    <td class="muted whitespace-nowrap" [title]="e.startedAt | date: 'medium'">
                      {{ e.startedAt | date: 'HH:mm:ss.SSS' }}
                    </td>
                    <td class="tabular-nums">{{ e.durationMs | duration }}</td>
                    <td
                      class="max-w-md truncate text-xs text-red-600 dark:text-red-400"
                      [title]="e.errorMessage ?? ''"
                    >
                      {{ e.errorMessage }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="muted px-4 py-6 text-center text-sm">Not started yet.</p>
        }
      </section>

      <section class="card mt-4 p-4">
        <h2 class="mb-4 text-sm font-semibold">Timeline</h2>
        <ol class="relative ml-2 border-l border-zinc-200 dark:border-zinc-800">
          @for (event of j.events; track event.id) {
            <li class="mb-4 ml-4">
              <span
                class="absolute -left-1.5 mt-1 size-3 rounded-full border-2 border-white dark:border-zinc-900"
                [class]="dot(event.type)"
              ></span>
              <div class="flex flex-wrap items-baseline gap-2">
                <code class="font-mono text-xs font-medium">{{ event.type }}</code>
                <span class="muted text-xs" [title]="event.createdAt | date: 'medium'">{{
                  event.createdAt | date: 'HH:mm:ss.SSS'
                }}</span>
              </div>
              @if ($any(event.payload)['error']) {
                <p class="mt-0.5 text-xs text-red-600 dark:text-red-400">
                  {{ $any(event.payload)['error'] }}
                </p>
              }
              @if ($any(event.payload)['nextAttemptAt']) {
                <p class="muted mt-0.5 text-xs">
                  next attempt {{ $any(event.payload)['nextAttemptAt'] | date: 'HH:mm:ss' }}
                </p>
              }
            </li>
          }
        </ol>
      </section>
    }
  `,
})
export class JobDetail {
  readonly id = input.required<string>();
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);

  protected readonly job = signal<Job | null>(null);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected priority = 0;

  protected readonly cancellable = computed(() =>
    CANCELLABLE.includes(this.job()?.status as JobStatus),
  );
  protected readonly finished = computed(() => FINISHED.includes(this.job()?.status as JobStatus));
  protected readonly canChangePriority = computed(
    () => this.auth.can('DEVELOPER') && ['WAITING', 'DELAYED'].includes(this.job()?.status ?? ''),
  );

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    inject(EventsService).on(['job.'], (event) => {
      if (event.data.jobId === this.id()) void this.load();
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      const job = await this.api.get<Job>(`/jobs/${this.id()}`);
      this.job.set(job);
      this.priority = job.priority;
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async act(action: 'retry' | 'cancel' | 'replay'): Promise<void> {
    try {
      const result = await this.api.post<{ id: string }>(`/jobs/${this.id()}/${action}`);
      if (action === 'replay') {
        this.ui.toast('Replayed as a new job');
        await this.router.navigate(['/jobs', result.id]);
        return;
      }
      this.ui.toast(action === 'retry' ? 'Job queued for retry' : 'Job cancelled');
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async changePriority(): Promise<void> {
    try {
      await this.api.patch(`/jobs/${this.id()}/priority`, { priority: Number(this.priority) });
      this.ui.toast('Priority updated');
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async remove(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Delete job?',
      message: 'The job and its history are removed permanently.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/jobs/${this.id()}`);
      this.ui.toast('Job deleted');
      await this.router.navigateByUrl('/jobs');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected dot(type: string): string {
    if (type.endsWith('completed')) return 'bg-emerald-500';
    if (type.endsWith('failed') || type.endsWith('dead_lettered')) return 'bg-red-500';
    if (type.endsWith('retrying') || type.endsWith('stalled')) return 'bg-amber-500';
    if (type.endsWith('started')) return 'bg-sky-500';
    return 'bg-zinc-400';
  }
}
