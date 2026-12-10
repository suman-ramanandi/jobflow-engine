import { DatePipe } from '@angular/common';
import { Component, DestroyRef, inject, signal } from '@angular/core';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { RelativeTimePipe } from '../../core/format';
import type { Schedule } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';
import { ScheduleForm } from './schedule-form';

@Component({
  selector: 'app-schedules-list',
  imports: [RouterLink, DatePipe, StateView, StatusBadge, ScheduleForm, RelativeTimePipe],
  template: `
    <div class="mb-6 flex items-center gap-3">
      <div>
        <h1 class="page-title">Schedules</h1>
        <p class="muted text-sm">Cron and one-time triggers that submit jobs to a queue.</p>
      </div>
      @if (auth.can('DEVELOPER') && !creating()) {
        <button class="btn-primary ml-auto" (click)="creating.set(true)">New schedule</button>
      }
    </div>

    @if (creating()) {
      <section class="card mb-4 p-4">
        <app-schedule-form (saved)="created($event)" (cancelled)="creating.set(false)" />
      </section>
    }

    <div class="card overflow-hidden">
      <app-state
        [loading]="loading() && !schedules().length"
        [error]="error()"
        [empty]="!loading() && !error() && !schedules().length"
        emptyTitle="No schedules"
        emptyHint="Create one to run a job on a cron expression or once at a set time."
        (retry)="load()"
      />
      @if (schedules().length) {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th>Schedule</th>
                <th>Queue</th>
                <th>When</th>
                <th>Status</th>
                <th>Next run</th>
                <th>Last run</th>
                <th>Runs</th>
                <th></th>
              </tr>
            </thead>
            <tbody>
              @for (s of schedules(); track s.id) {
                <tr>
                  <td>
                    <a [routerLink]="['/schedules', s.id]" class="font-medium hover:underline">{{
                      s.name
                    }}</a>
                    <p class="muted font-mono text-xs">{{ s.jobName }}</p>
                  </td>
                  <td>
                    <a [routerLink]="['/queues', s.queueId]" class="hover:underline">{{
                      s.queue?.name
                    }}</a>
                  </td>
                  <td>
                    @if (s.cronExpression) {
                      <code class="font-mono text-xs">{{ s.cronExpression }}</code>
                      <span class="muted text-xs"> {{ s.timezone }}</span>
                    } @else {
                      <span class="text-xs">once, {{ s.runAt | date: 'medium' }}</span>
                    }
                  </td>
                  <td><app-status [value]="s.isPaused ? 'paused' : 'active'" /></td>
                  <td class="muted whitespace-nowrap">
                    {{ s.nextRunAt ? (s.nextRunAt | relative) : '—' }}
                  </td>
                  <td class="muted whitespace-nowrap">
                    {{ s.lastRunAt ? (s.lastRunAt | relative) : 'never' }}
                  </td>
                  <td class="tabular-nums">{{ s._count?.jobs ?? 0 }}</td>
                  <td class="text-right whitespace-nowrap">
                    @if (auth.can('DEVELOPER')) {
                      <button class="btn-ghost text-xs" (click)="togglePaused(s)">
                        {{ s.isPaused ? 'Resume' : 'Pause' }}
                      </button>
                      <button class="btn-ghost text-xs text-red-600" (click)="remove(s)">
                        Delete
                      </button>
                    }
                  </td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class SchedulesList {
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly schedules = signal<Schedule[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly creating = signal(false);

  constructor() {
    void this.load();
    // Schedules don't emit events of their own; a slow poll keeps next/last run honest.
    const timer = setInterval(() => void this.load(), 15_000);
    inject(DestroyRef).onDestroy(() => clearInterval(timer));
  }

  async load(): Promise<void> {
    try {
      this.schedules.set(await this.api.get<Schedule[]>('/schedules'));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async created(schedule: Schedule): Promise<void> {
    this.creating.set(false);
    this.ui.toast(`Created ${schedule.name}`);
    await this.router.navigate(['/schedules', schedule.id]);
  }

  protected async togglePaused(schedule: Schedule): Promise<void> {
    try {
      await this.api.post(`/schedules/${schedule.id}/${schedule.isPaused ? 'resume' : 'pause'}`);
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async remove(schedule: Schedule): Promise<void> {
    const ok = await this.ui.confirm({
      title: `Delete ${schedule.name}?`,
      message: 'It stops firing straight away. Jobs it already created are kept.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/schedules/${schedule.id}`);
      this.ui.toast('Schedule deleted');
      await this.load();
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
