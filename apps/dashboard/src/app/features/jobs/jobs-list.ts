import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { ActivatedRoute, Router } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { JOB_STATUSES, type JobStatus, type Queue } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { JobsTable, type JobFilters } from './jobs-table';

@Component({
  selector: 'app-jobs-list',
  imports: [FormsModule, JobsTable],
  template: `
    <div class="mb-4 flex flex-wrap items-center gap-3">
      <h1 class="page-title">Jobs</h1>
      @if (auth.can('DEVELOPER')) {
        <button class="btn-secondary ml-auto" (click)="retryFailed()">Retry all failed</button>
      }
    </div>

    <div class="card mb-4 flex flex-wrap items-end gap-3 p-3">
      <div class="min-w-56 flex-1">
        <label class="label" for="search">Search</label>
        <input
          id="search"
          class="input"
          placeholder="Job id or name"
          [ngModel]="search()"
          (ngModelChange)="onSearch($event)"
        />
      </div>
      <div>
        <label class="label" for="queue">Queue</label>
        <select
          id="queue"
          class="input"
          [ngModel]="queueId()"
          (ngModelChange)="update({ queueId: $event || null })"
        >
          <option value="">All queues</option>
          @for (q of queues(); track q.id) {
            <option [value]="q.id">{{ q.application?.name }} / {{ q.name }}</option>
          }
        </select>
      </div>
      <div class="flex flex-wrap gap-1">
        @for (s of statuses; track s) {
          <button
            class="rounded-md border px-2 py-1 text-xs font-medium"
            [class]="
              selected().includes(s)
                ? 'border-indigo-500 bg-indigo-50 text-indigo-700 dark:bg-indigo-500/10 dark:text-indigo-300'
                : 'border-zinc-200 text-zinc-600 hover:bg-zinc-50 dark:border-zinc-700 dark:text-zinc-400 dark:hover:bg-zinc-800'
            "
            (click)="toggle(s)"
          >
            {{ s.toLowerCase() }}
          </button>
        }
      </div>
    </div>

    <div class="card overflow-hidden">
      <app-jobs-table [filters]="filters()" />
    </div>
  `,
})
export class JobsList {
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly route = inject(ActivatedRoute);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);
  protected readonly statuses = JOB_STATUSES;
  protected readonly queues = signal<Queue[]>([]);
  private searchTimer?: ReturnType<typeof setTimeout>;

  private readonly params = signal(this.route.snapshot.queryParamMap);
  protected readonly selected = computed(
    () => (this.params().get('status')?.split(',').filter(Boolean) ?? []) as JobStatus[],
  );
  protected readonly queueId = computed(() => this.params().get('queueId') ?? '');
  protected readonly search = computed(() => this.params().get('search') ?? '');
  protected readonly filters = computed<JobFilters>(() => ({
    status: this.selected(),
    queueId: this.queueId() || undefined,
    search: this.search() || undefined,
  }));

  constructor() {
    this.route.queryParamMap.subscribe((p) => this.params.set(p));
    this.api.get<Queue[]>('/queues').then(
      (q) => this.queues.set(q),
      () => undefined,
    );
  }

  protected toggle(status: JobStatus): void {
    const current = this.selected();
    const next = current.includes(status)
      ? current.filter((s) => s !== status)
      : [...current, status];
    this.update({ status: next.join(',') || null });
  }

  protected onSearch(value: string): void {
    clearTimeout(this.searchTimer);
    this.searchTimer = setTimeout(() => this.update({ search: value.trim() || null }), 300);
  }

  protected update(params: Record<string, string | null>): void {
    void this.router.navigate([], {
      queryParams: params,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  protected async retryFailed(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Retry failed jobs?',
      message: this.queueId()
        ? 'Every failed job in this queue gets a fresh set of attempts (up to 500 at a time).'
        : 'Every failed job in the organization gets a fresh set of attempts (up to 500 at a time).',
      confirmLabel: 'Retry',
    });
    if (!ok) return;
    try {
      const result = await this.api.post<{ retried: number }>('/jobs/retry-failed', {
        queueId: this.queueId() || undefined,
      });
      this.ui.toast(`Retried ${result.retried} job(s)`);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
