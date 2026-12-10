import { DatePipe } from '@angular/common';
import { Component, DestroyRef, effect, inject, input, signal, untracked } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { DurationPipe, RelativeTimePipe } from '../../core/format';
import type { Schedule, ScheduleRun } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { JsonBlock } from '../../shared/json-block';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';
import { ScheduleForm } from './schedule-form';

@Component({
  selector: 'app-schedule-detail',
  imports: [
    RouterLink,
    DatePipe,
    StateView,
    StatusBadge,
    JsonBlock,
    ScheduleForm,
    RelativeTimePipe,
    DurationPipe,
  ],
  template: `
    <a routerLink="/schedules" class="muted text-sm hover:underline">← Schedules</a>
    <app-state
      [loading]="loading() && !schedule()"
      [error]="schedule() ? null : error()"
      (retry)="load()"
    />

    @if (schedule(); as s) {
      <div class="mt-2 mb-6 flex flex-wrap items-start gap-3">
        <div>
          <div class="flex items-center gap-2">
            <h1 class="page-title">{{ s.name }}</h1>
            <app-status [value]="s.isPaused ? 'paused' : 'active'" />
          </div>
          <p class="muted text-sm">
            Submits <code class="font-mono text-xs">{{ s.jobName }}</code> to
            <a [routerLink]="['/queues', s.queueId]" class="hover:underline">{{ s.queue?.name }}</a>
          </p>
        </div>
        @if (auth.can('DEVELOPER')) {
          <div class="ml-auto flex gap-2">
            <button class="btn-secondary" (click)="setPaused(!s.isPaused)">
              {{ s.isPaused ? 'Resume' : 'Pause' }}
            </button>
            <button class="btn-secondary" (click)="editing.set(!editing())">
              {{ editing() ? 'Close' : 'Edit' }}
            </button>
            <button class="btn-ghost text-red-600" (click)="remove()">Delete</button>
          </div>
        }
      </div>

      @if (editing()) {
        <section class="card mb-4 p-4">
          <app-schedule-form [schedule]="s" (saved)="saved()" (cancelled)="editing.set(false)" />
        </section>
      }

      <section class="card grid gap-x-8 gap-y-2 p-4 text-sm sm:grid-cols-2 lg:grid-cols-3">
        @if (s.cronExpression) {
          <div>
            <span class="muted">Cron</span>
            <code class="float-right font-mono text-xs">{{ s.cronExpression }}</code>
          </div>
          <div>
            <span class="muted">Timezone</span> <span class="float-right">{{ s.timezone }}</span>
          </div>
        } @else {
          <div>
            <span class="muted">Runs once at</span>
            <span class="float-right">{{ s.runAt | date: 'medium' }}</span>
          </div>
        }
        <div>
          <span class="muted">Next run</span>
          <span class="float-right">{{ s.nextRunAt ? (s.nextRunAt | date: 'medium') : '—' }}</span>
        </div>
        <div>
          <span class="muted">Last run</span>
          <span class="float-right">{{ s.lastRunAt ? (s.lastRunAt | relative) : 'never' }}</span>
        </div>
        <div>
          <span class="muted">Priority</span>
          <span class="float-right">{{ s.jobOptions.priority ?? 'queue default' }}</span>
        </div>
        <div>
          <span class="muted">Max attempts</span>
          <span class="float-right">{{ s.jobOptions.attempts ?? 'queue default' }}</span>
        </div>
        <div>
          <span class="muted">Timeout</span>
          <span class="float-right">{{
            s.jobOptions.timeoutMs ? (s.jobOptions.timeoutMs | duration) : 'queue default'
          }}</span>
        </div>
      </section>

      <section class="card mt-4 p-4">
        <h2 class="mb-2 text-sm font-semibold">Payload</h2>
        <app-json [value]="s.payload" />
      </section>

      <section class="card mt-4 overflow-hidden">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Recent runs
        </h2>
        @if (!runs().length) {
          <p class="muted p-4 text-sm">No runs yet.</p>
        } @else {
          <div class="overflow-x-auto">
            <table class="table">
              <thead>
                <tr>
                  <th>Job</th>
                  <th>Status</th>
                  <th>Created</th>
                  <th>Duration</th>
                  <th>Error</th>
                </tr>
              </thead>
              <tbody>
                @for (run of runs(); track run.id) {
                  <tr>
                    <td>
                      <a
                        [routerLink]="['/jobs', run.id]"
                        class="font-mono text-xs hover:underline"
                        >{{ run.id.slice(0, 8) }}</a
                      >
                    </td>
                    <td><app-status [value]="run.status" /></td>
                    <td class="muted whitespace-nowrap">{{ run.createdAt | date: 'medium' }}</td>
                    <td class="tabular-nums">
                      {{ run.durationMs === null ? '—' : (run.durationMs | duration) }}
                    </td>
                    <td class="max-w-md truncate text-xs text-red-600 dark:text-red-400">
                      {{ run.errorMessage }}
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        }
      </section>
    }
  `,
})
export class ScheduleDetail {
  readonly id = input.required<string>();
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly schedule = signal<Schedule | null>(null);
  protected readonly runs = signal<ScheduleRun[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly editing = signal(false);

  constructor() {
    effect(() => {
      this.id();
      untracked(() => void this.load());
    });
    const timer = setInterval(() => void this.load(), 10_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      const [schedule, runs] = await Promise.all([
        this.api.get<Schedule>(`/schedules/${this.id()}`),
        this.api.get<ScheduleRun[]>(`/schedules/${this.id()}/runs`),
      ]);
      this.schedule.set(schedule);
      this.runs.set(runs);
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async setPaused(paused: boolean): Promise<void> {
    try {
      await this.api.post(`/schedules/${this.id()}/${paused ? 'pause' : 'resume'}`);
      this.ui.toast(paused ? 'Schedule paused' : 'Schedule resumed');
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async saved(): Promise<void> {
    this.editing.set(false);
    this.ui.toast('Schedule saved');
    await this.load();
  }

  protected async remove(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Delete schedule?',
      message: 'It stops firing straight away. Jobs it already created are kept.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/schedules/${this.id()}`);
      this.ui.toast('Schedule deleted');
      await this.router.navigateByUrl('/schedules');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
