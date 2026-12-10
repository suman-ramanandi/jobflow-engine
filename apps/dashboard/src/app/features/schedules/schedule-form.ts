import { Component, effect, inject, input, output, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, errorMessage } from '../../core/api.service';
import type { Queue, Schedule } from '../../core/models';

const CRON_PRESETS = [
  { label: 'Every minute', value: '* * * * *' },
  { label: 'Every 15 minutes', value: '*/15 * * * *' },
  { label: 'Hourly', value: '0 * * * *' },
  { label: 'Daily at 02:00', value: '0 2 * * *' },
  { label: 'Mondays at 09:00', value: '0 9 * * 1' },
];

// Browsers without Intl.supportedValuesOf still get something sensible to pick from.
const TIMEZONES: string[] = (
  Intl as { supportedValuesOf?: (key: string) => string[] }
).supportedValuesOf?.('timeZone') ?? ['UTC'];

@Component({
  selector: 'app-schedule-form',
  imports: [FormsModule],
  template: `
    <form class="space-y-4" (ngSubmit)="submit()">
      <div class="grid gap-3 sm:grid-cols-3">
        @if (!schedule()) {
          <div>
            <label class="label" for="s-queue">Queue</label>
            <select id="s-queue" class="input" name="queueId" [(ngModel)]="queueId" required>
              <option value="" disabled>Pick a queue</option>
              @for (q of queues(); track q.id) {
                <option [value]="q.id">{{ q.application?.name }} / {{ q.name }}</option>
              }
            </select>
          </div>
        }
        <div>
          <label class="label" for="s-name">Name</label>
          <input
            id="s-name"
            class="input"
            name="name"
            [(ngModel)]="name"
            required
            maxlength="100"
            placeholder="nightly-report"
          />
        </div>
        <div>
          <label class="label" for="s-job">Job name</label>
          <input
            id="s-job"
            class="input font-mono"
            name="jobName"
            [(ngModel)]="jobName"
            required
            pattern="[\\w.:-]+"
            placeholder="report.generate"
          />
        </div>
      </div>

      <div class="flex gap-4 text-sm">
        <label class="flex items-center gap-2">
          <input type="radio" name="kind" value="cron" [(ngModel)]="kind" /> Recurring (cron)
        </label>
        <label class="flex items-center gap-2">
          <input type="radio" name="kind" value="once" [(ngModel)]="kind" /> Run once
        </label>
      </div>

      @if (kind === 'cron') {
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="label" for="s-cron">Cron expression</label>
            <input
              id="s-cron"
              class="input font-mono"
              name="cron"
              [(ngModel)]="cron"
              required
              placeholder="0 2 * * *"
            />
            <div class="mt-1 flex flex-wrap gap-1">
              @for (preset of presets; track preset.value) {
                <button
                  type="button"
                  class="rounded bg-zinc-100 px-1.5 py-0.5 text-xs hover:bg-zinc-200 dark:bg-zinc-800 dark:hover:bg-zinc-700"
                  (click)="cron = preset.value"
                >
                  {{ preset.label }}
                </button>
              }
            </div>
          </div>
          <div>
            <label class="label" for="s-tz">Timezone</label>
            <input
              id="s-tz"
              class="input"
              name="timezone"
              [(ngModel)]="timezone"
              list="tz-list"
              required
            />
            <datalist id="tz-list">
              @for (tz of timezones; track tz) {
                <option [value]="tz"></option>
              }
            </datalist>
          </div>
        </div>
      } @else {
        <div class="grid gap-3 sm:grid-cols-3">
          <div>
            <label class="label" for="s-at">Run at (your local time)</label>
            <input
              id="s-at"
              class="input"
              type="datetime-local"
              name="runAt"
              [(ngModel)]="runAt"
              required
            />
          </div>
        </div>
      }

      <div class="grid gap-3 sm:grid-cols-3">
        <div>
          <label class="label" for="s-prio">Priority (0–100)</label>
          <input
            id="s-prio"
            class="input"
            type="number"
            name="priority"
            [(ngModel)]="priority"
            min="0"
            max="100"
            placeholder="queue default"
          />
        </div>
        <div>
          <label class="label" for="s-att">Max attempts</label>
          <input
            id="s-att"
            class="input"
            type="number"
            name="attempts"
            [(ngModel)]="attempts"
            min="1"
            placeholder="queue default"
          />
        </div>
        <div>
          <label class="label" for="s-to">Timeout (ms)</label>
          <input
            id="s-to"
            class="input"
            type="number"
            name="timeoutMs"
            [(ngModel)]="timeoutMs"
            min="100"
            placeholder="queue default"
          />
        </div>
      </div>

      <div>
        <label class="label" for="s-payload">Payload (JSON object)</label>
        <textarea
          id="s-payload"
          class="input h-28 font-mono text-xs"
          name="payload"
          [(ngModel)]="payload"
        ></textarea>
      </div>

      @if (error()) {
        <p class="text-sm text-red-600 dark:text-red-400">{{ error() }}</p>
      }
      <div class="flex justify-end gap-2">
        <button type="button" class="btn-ghost" (click)="cancelled.emit()">Cancel</button>
        <button class="btn-primary" [disabled]="saving()">
          {{ schedule() ? 'Save' : 'Create schedule' }}
        </button>
      </div>
    </form>
  `,
})
export class ScheduleForm {
  readonly schedule = input<Schedule | null>(null);
  readonly saved = output<Schedule>();
  readonly cancelled = output<void>();

  private readonly api = inject(Api);
  protected readonly queues = signal<Queue[]>([]);
  protected readonly saving = signal(false);
  protected readonly error = signal<string | null>(null);
  protected readonly presets = CRON_PRESETS;
  protected readonly timezones = TIMEZONES;

  protected queueId = '';
  protected name = '';
  protected jobName = '';
  protected kind: 'cron' | 'once' = 'cron';
  protected cron = '0 * * * *';
  protected timezone = Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
  protected runAt = '';
  protected priority: number | null = null;
  protected attempts: number | null = null;
  protected timeoutMs: number | null = null;
  protected payload = '{}';

  constructor() {
    effect(() => {
      const s = this.schedule();
      if (!s) {
        this.api.get<Queue[]>('/queues').then(
          (q) => this.queues.set(q),
          () => undefined,
        );
        return;
      }
      this.name = s.name;
      this.jobName = s.jobName;
      this.kind = s.cronExpression ? 'cron' : 'once';
      this.cron = s.cronExpression ?? this.cron;
      this.timezone = s.timezone;
      this.runAt = s.runAt ? toLocalInput(new Date(s.runAt)) : '';
      this.priority = s.jobOptions.priority ?? null;
      this.attempts = s.jobOptions.attempts ?? null;
      this.timeoutMs = s.jobOptions.timeoutMs ?? null;
      this.payload = JSON.stringify(s.payload, null, 2);
    });
  }

  async submit(): Promise<void> {
    let payload: unknown;
    try {
      payload = JSON.parse(this.payload || '{}');
    } catch {
      this.error.set('Payload is not valid JSON');
      return;
    }
    if (typeof payload !== 'object' || payload === null || Array.isArray(payload)) {
      this.error.set('Payload must be a JSON object');
      return;
    }

    const jobOptions: Record<string, number> = {};
    if (this.priority !== null) jobOptions['priority'] = this.priority;
    if (this.attempts !== null) jobOptions['attempts'] = this.attempts;
    if (this.timeoutMs !== null) jobOptions['timeoutMs'] = this.timeoutMs;

    const body = {
      name: this.name.trim(),
      jobName: this.jobName.trim(),
      payload,
      jobOptions,
      ...(this.kind === 'cron'
        ? { cronExpression: this.cron.trim(), timezone: this.timezone }
        : { runAt: new Date(this.runAt).toISOString() }),
    };

    this.saving.set(true);
    this.error.set(null);
    try {
      const current = this.schedule();
      const result = current
        ? await this.api.patch<Schedule>(`/schedules/${current.id}`, body)
        : await this.api.post<Schedule>('/schedules', { ...body, queueId: this.queueId });
      this.saved.emit(result);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.saving.set(false);
    }
  }
}

function toLocalInput(date: Date): string {
  const shifted = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 16);
}
