import { Component, DestroyRef, computed, inject, signal } from '@angular/core';
import { RouterLink } from '@angular/router';
import type { ChartConfiguration } from 'chart.js';
import { Api, errorMessage } from '../../core/api.service';
import { EventsService } from '../../core/events.service';
import {
  DurationPipe,
  NumberPipe,
  PercentPipe,
  RelativeTimePipe,
  formatNumber,
  formatPercent,
} from '../../core/format';
import type { DashboardMetrics } from '../../core/models';
import { ChartView } from '../../shared/chart';
import { StatCard } from '../../shared/stat-card';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';

type Range = DashboardMetrics['range'];

const PALETTE = [
  '#6366f1',
  '#10b981',
  '#f59e0b',
  '#ef4444',
  '#06b6d4',
  '#a855f7',
  '#84cc16',
  '#f43f5e',
];

@Component({
  selector: 'app-overview',
  imports: [
    StatCard,
    ChartView,
    StateView,
    StatusBadge,
    RouterLink,
    DurationPipe,
    PercentPipe,
    NumberPipe,
    RelativeTimePipe,
  ],
  template: `
    <div class="mb-6 flex flex-wrap items-center gap-3">
      <h1 class="page-title">Dashboard</h1>
      <div class="ml-auto inline-flex rounded-lg border border-zinc-200 p-0.5 dark:border-zinc-800">
        @for (r of ranges; track r) {
          <button
            class="rounded-md px-2.5 py-1 text-xs font-medium"
            [class]="
              range() === r
                ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
                : 'muted hover:text-zinc-900 dark:hover:text-white'
            "
            (click)="setRange(r)"
          >
            {{ r }}
          </button>
        }
      </div>
    </div>

    <app-state
      [loading]="loading() && !metrics()"
      [error]="metrics() ? null : error()"
      (retry)="load()"
    />

    @if (metrics(); as m) {
      <div class="grid grid-cols-2 gap-3 md:grid-cols-4 xl:grid-cols-8">
        <app-stat label="Total jobs" [value]="fmt(m.totals.all)" link="/jobs" />
        <app-stat
          label="Active"
          [value]="fmt(m.totals.active)"
          accent="text-sky-600 dark:text-sky-400"
          link="/jobs"
          [query]="{ status: 'ACTIVE' }"
        />
        <app-stat
          label="Waiting"
          [value]="fmt(m.totals.waiting)"
          link="/jobs"
          [query]="{ status: 'WAITING' }"
        />
        <app-stat
          label="Delayed"
          [value]="fmt(m.totals.delayed)"
          link="/jobs"
          [query]="{ status: 'DELAYED' }"
        />
        <app-stat
          label="Completed"
          [value]="fmt(m.totals.completed)"
          accent="text-emerald-600 dark:text-emerald-400"
          link="/jobs"
          [query]="{ status: 'COMPLETED' }"
        />
        <app-stat
          label="Failed"
          [value]="fmt(m.totals.failed)"
          accent="text-red-600 dark:text-red-400"
          link="/jobs"
          [query]="{ status: 'FAILED' }"
        />
        <app-stat label="Dead letter" [value]="fmt(m.totals.deadLettered)" link="/dead-letter" />
        <app-stat
          label="Workers online"
          [value]="fmt(m.workers.online)"
          [hint]="pct(m.workers.utilization) + ' busy'"
          link="/workers"
        />
      </div>

      <div class="mt-3 grid grid-cols-2 gap-3 md:grid-cols-4">
        <app-stat
          label="Throughput"
          [value]="(m.throughput.perMinute | num: 1) + ' / min'"
          [hint]="'attempts, last ' + m.range"
        />
        <app-stat
          label="Failure rate"
          [value]="m.throughput.failureRate | percent"
          [hint]="(m.throughput.failed | num) + ' failed attempts'"
          [accent]="m.throughput.failureRate > 0.1 ? 'text-red-600 dark:text-red-400' : ''"
        />
        <app-stat
          label="Execution p95"
          [value]="m.latency.execution?.p95 ?? null | duration"
          [hint]="
            'p50 ' +
            (m.latency.execution?.p50 ?? null | duration) +
            ' · p99 ' +
            (m.latency.execution?.p99 ?? null | duration)
          "
        />
        <app-stat
          label="Queue wait p95"
          [value]="m.latency.wait?.p95 ?? null | duration"
          [hint]="'avg ' + (m.latency.wait?.avg ?? null | duration)"
        />
      </div>

      <div class="mt-6 grid gap-4 lg:grid-cols-3">
        <section class="card p-4 lg:col-span-2">
          <h2 class="mb-3 text-sm font-semibold">Jobs processed</h2>
          <app-chart type="bar" [data]="throughputChart()" [options]="stackedOptions" />
        </section>
        <section class="card p-4">
          <h2 class="mb-3 text-sm font-semibold">Completed vs failed</h2>
          <app-chart type="doughnut" [data]="outcomeChart()" [options]="doughnutOptions" />
        </section>
        <section class="card p-4 lg:col-span-2">
          <h2 class="mb-3 text-sm font-semibold">Execution latency</h2>
          <app-chart type="line" [data]="latencyChart()" [options]="latencyOptions" />
        </section>
        <section class="card p-4">
          <h2 class="mb-3 text-sm font-semibold">Queue distribution</h2>
          @if (m.queueDistribution.length) {
            <app-chart type="doughnut" [data]="queueChart()" [options]="doughnutOptions" />
          } @else {
            <p class="muted py-16 text-center text-sm">No jobs in this range.</p>
          }
        </section>
        <section class="card p-4 lg:col-span-2">
          <h2 class="mb-3 text-sm font-semibold">Worker utilization</h2>
          @if (m.workers.items.length) {
            <app-chart
              type="bar"
              [data]="workerChart()"
              [options]="workerOptions"
              [height]="Math.max(120, m.workers.items.length * 34)"
            />
          } @else {
            <p class="muted py-12 text-center text-sm">
              No workers are online. Start one with <code class="font-mono">pnpm dev:worker</code>.
            </p>
          }
        </section>
        <section class="card p-4">
          <div class="mb-3 flex items-center justify-between">
            <h2 class="text-sm font-semibold">Queue health</h2>
            <a routerLink="/queues" class="text-xs text-indigo-600 dark:text-indigo-400"
              >All queues</a
            >
          </div>
          <dl class="space-y-2 text-sm">
            <div class="flex justify-between">
              <dt><app-status value="healthy" /></dt>
              <dd class="tabular-nums">{{ m.queues.health.healthy }}</dd>
            </div>
            <div class="flex justify-between">
              <dt><app-status value="degraded" /></dt>
              <dd class="tabular-nums">{{ m.queues.health.degraded }}</dd>
            </div>
            <div class="flex justify-between">
              <dt><app-status value="failed" /></dt>
              <dd class="tabular-nums">{{ m.queues.health.failed }}</dd>
            </div>
          </dl>
        </section>
      </div>

      <section class="card mt-4">
        <h2 class="border-b border-zinc-200 px-4 py-3 text-sm font-semibold dark:border-zinc-800">
          Recent activity
        </h2>
        @if (m.recentActivity.length) {
          <ul class="divide-y divide-zinc-100 dark:divide-zinc-800">
            @for (event of m.recentActivity; track event.id) {
              <li class="flex items-center gap-3 px-4 py-2 text-sm">
                <code class="w-36 shrink-0 font-mono text-xs text-zinc-500">{{ event.type }}</code>
                @if (event.jobId) {
                  <a
                    [routerLink]="['/jobs', event.jobId]"
                    class="truncate font-medium hover:underline"
                    >{{ $any(event.payload)['name'] }}</a
                  >
                } @else {
                  <span class="truncate">{{ $any(event.payload)['name'] }}</span>
                }
                @if ($any(event.payload)['error']) {
                  <span class="truncate text-xs text-red-600 dark:text-red-400">{{
                    $any(event.payload)['error']
                  }}</span>
                }
                <span class="muted ml-auto shrink-0 text-xs">{{ event.createdAt | relative }}</span>
              </li>
            }
          </ul>
        } @else {
          <p class="muted px-4 py-8 text-center text-sm">
            No activity yet. Submit a job to see it here.
          </p>
        }
      </section>
    }
  `,
})
export class Overview {
  private readonly api = inject(Api);
  protected readonly Math = Math;
  protected readonly ranges: Range[] = ['1h', '24h', '7d'];
  protected readonly range = signal<Range>('1h');
  protected readonly metrics = signal<DashboardMetrics | null>(null);
  protected readonly loading = signal(false);
  protected readonly error = signal<string | null>(null);
  private reloadTimer?: ReturnType<typeof setTimeout>;

  protected readonly stackedOptions: ChartConfiguration['options'] = {
    scales: {
      x: { stacked: true, ticks: { maxTicksLimit: 8 } },
      y: { stacked: true, beginAtZero: true, ticks: { precision: 0 } },
    },
  };
  protected readonly latencyOptions: ChartConfiguration['options'] = {
    scales: {
      x: { ticks: { maxTicksLimit: 8 } },
      y: { beginAtZero: true, title: { display: true, text: 'ms' } },
    },
  };
  protected readonly doughnutOptions: ChartConfiguration['options'] = {
    plugins: { legend: { position: 'bottom' } },
    cutout: '65%',
  } as ChartConfiguration['options'];
  protected readonly workerOptions: ChartConfiguration['options'] = {
    indexAxis: 'y',
    scales: {
      x: { beginAtZero: true, max: 100, title: { display: true, text: '% of slots busy' } },
    },
    plugins: { legend: { display: false } },
  };

  protected readonly throughputChart = computed<ChartConfiguration['data']>(() => {
    const series = this.metrics()?.throughput.series ?? [];
    return {
      labels: series.map((p) => this.bucketLabel(p.bucket)),
      datasets: [
        {
          label: 'Succeeded',
          data: series.map((p) => p.succeeded),
          backgroundColor: '#10b981',
          borderRadius: 2,
        },
        {
          label: 'Failed',
          data: series.map((p) => p.failed),
          backgroundColor: '#ef4444',
          borderRadius: 2,
        },
      ],
    };
  });

  protected readonly latencyChart = computed<ChartConfiguration['data']>(() => {
    const series = this.metrics()?.throughput.series ?? [];
    return {
      labels: series.map((p) => this.bucketLabel(p.bucket)),
      datasets: [
        {
          label: 'p95',
          data: series.map((p) => p.p95Ms),
          borderColor: '#6366f1',
          backgroundColor: 'rgba(99,102,241,0.1)',
          fill: true,
          tension: 0.3,
          pointRadius: 0,
          spanGaps: true,
        },
        {
          label: 'avg',
          data: series.map((p) => p.avgMs),
          borderColor: '#06b6d4',
          tension: 0.3,
          pointRadius: 0,
          spanGaps: true,
        },
      ],
    };
  });

  protected readonly outcomeChart = computed<ChartConfiguration['data']>(() => {
    const t = this.metrics()?.totals;
    return {
      labels: ['Completed', 'Failed', 'Cancelled'],
      datasets: [
        {
          data: [t?.completed ?? 0, t?.failed ?? 0, t?.cancelled ?? 0],
          backgroundColor: ['#10b981', '#ef4444', '#a1a1aa'],
          borderWidth: 0,
        },
      ],
    };
  });

  protected readonly queueChart = computed<ChartConfiguration['data']>(() => {
    const rows = this.metrics()?.queueDistribution ?? [];
    return {
      labels: rows.map((r) => r.name),
      datasets: [
        {
          data: rows.map((r) => r.count),
          backgroundColor: rows.map((_, i) => PALETTE[i % PALETTE.length]),
          borderWidth: 0,
        },
      ],
    };
  });

  protected readonly workerChart = computed<ChartConfiguration['data']>(() => {
    const workers = this.metrics()?.workers.items ?? [];
    return {
      labels: workers.map((w) => w.name),
      datasets: [
        {
          label: 'Utilization',
          data: workers.map((w) =>
            w.concurrency ? Math.round((w.activeJobs / w.concurrency) * 100) : 0,
          ),
          backgroundColor: '#6366f1',
          borderRadius: 3,
        },
      ],
    };
  });

  constructor() {
    void this.load();
    // Live events trigger a debounced refresh instead of a reload per event.
    inject(EventsService).on(['job.', 'worker.', 'queue.'], () => this.scheduleReload());
    const interval = setInterval(() => void this.load(), 30_000);
    inject(DestroyRef).onDestroy(() => {
      clearInterval(interval);
      clearTimeout(this.reloadTimer);
    });
  }

  protected setRange(range: Range): void {
    this.range.set(range);
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.metrics.set(await this.api.get<DashboardMetrics>('/metrics', { range: this.range() }));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected fmt(n: number): string {
    return formatNumber(n);
  }

  protected pct(n: number): string {
    return formatPercent(n);
  }

  private scheduleReload(): void {
    if (this.reloadTimer) return;
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      void this.load();
    }, 1500);
  }

  private bucketLabel(iso: string): string {
    const d = new Date(iso);
    return this.range() === '7d'
      ? d.toLocaleString(undefined, { weekday: 'short', hour: '2-digit' })
      : d.toLocaleTimeString(undefined, { hour: '2-digit', minute: '2-digit' });
  }
}
