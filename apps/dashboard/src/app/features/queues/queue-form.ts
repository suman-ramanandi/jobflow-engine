import { Component, inject, input, output, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Api, errorMessage } from '../../core/api.service';
import type { BackoffType, Queue } from '../../core/models';
import { UiService } from '../../core/ui.service';

interface FormModel {
  name: string;
  description: string;
  concurrency: number;
  rateLimitMax: number | null;
  rateLimitDurationMs: number | null;
  defaultMaxAttempts: number;
  backoffType: BackoffType;
  backoffDelayMs: number;
  backoffMaxDelayMs: number;
  backoffJitter: number;
  backoffCustomDelays: string;
  defaultTimeoutMs: number;
  completedRetentionDays: number;
  failedRetentionDays: number;
}

const DEFAULTS: FormModel = {
  name: '',
  description: '',
  concurrency: 10,
  rateLimitMax: null,
  rateLimitDurationMs: null,
  defaultMaxAttempts: 3,
  backoffType: 'EXPONENTIAL',
  backoffDelayMs: 1000,
  backoffMaxDelayMs: 300_000,
  backoffJitter: 0.2,
  backoffCustomDelays: '',
  defaultTimeoutMs: 60_000,
  completedRetentionDays: 7,
  failedRetentionDays: 30,
};

/** Create a queue (with applicationId) or edit one (with queue). */
@Component({
  selector: 'app-queue-form',
  imports: [FormsModule],
  template: `
    <form class="space-y-4" (ngSubmit)="submit()" #form="ngForm">
      <div class="grid gap-3 sm:grid-cols-3">
        @if (!queue()) {
          <div>
            <label class="label" for="q-name">Name</label>
            <input
              id="q-name"
              class="input"
              name="name"
              [(ngModel)]="model.name"
              required
              pattern="[a-z0-9][a-z0-9._-]*"
              maxlength="64"
              placeholder="email"
            />
          </div>
        }
        <div [class.sm:col-span-2]="!queue()" [class.sm:col-span-3]="!!queue()">
          <label class="label" for="q-desc">Description</label>
          <input
            id="q-desc"
            class="input"
            name="description"
            [(ngModel)]="model.description"
            maxlength="500"
          />
        </div>
      </div>

      <fieldset class="grid gap-3 sm:grid-cols-4">
        <legend class="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          Throughput
        </legend>
        <div>
          <label class="label" for="q-conc">Concurrency (all workers)</label>
          <input
            id="q-conc"
            class="input"
            type="number"
            name="concurrency"
            [(ngModel)]="model.concurrency"
            min="1"
            max="1000"
            required
          />
        </div>
        <div>
          <label class="label" for="q-rl">Rate limit: jobs</label>
          <input
            id="q-rl"
            class="input"
            type="number"
            name="rateLimitMax"
            [(ngModel)]="model.rateLimitMax"
            min="1"
            placeholder="none"
          />
        </div>
        <div>
          <label class="label" for="q-rld">per (ms)</label>
          <input
            id="q-rld"
            class="input"
            type="number"
            name="rateLimitDurationMs"
            [(ngModel)]="model.rateLimitDurationMs"
            min="100"
            placeholder="1000"
          />
        </div>
        <div>
          <label class="label" for="q-timeout">Default timeout (ms)</label>
          <input
            id="q-timeout"
            class="input"
            type="number"
            name="defaultTimeoutMs"
            [(ngModel)]="model.defaultTimeoutMs"
            min="100"
            required
          />
        </div>
      </fieldset>

      <fieldset class="grid gap-3 sm:grid-cols-5">
        <legend class="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          Retries
        </legend>
        <div>
          <label class="label" for="q-att">Max attempts</label>
          <input
            id="q-att"
            class="input"
            type="number"
            name="defaultMaxAttempts"
            [(ngModel)]="model.defaultMaxAttempts"
            min="1"
            max="50"
            required
          />
        </div>
        <div>
          <label class="label" for="q-bt">Backoff</label>
          <select id="q-bt" class="input" name="backoffType" [(ngModel)]="model.backoffType">
            <option value="EXPONENTIAL">Exponential</option>
            <option value="FIXED">Fixed</option>
            <option value="CUSTOM">Custom</option>
          </select>
        </div>
        @if (model.backoffType === 'CUSTOM') {
          <div class="sm:col-span-2">
            <label class="label" for="q-custom">Delays (ms, comma-separated)</label>
            <input
              id="q-custom"
              class="input"
              name="backoffCustomDelays"
              [(ngModel)]="model.backoffCustomDelays"
              placeholder="1000, 10000, 60000"
              required
            />
          </div>
        } @else {
          <div>
            <label class="label" for="q-bd">Base delay (ms)</label>
            <input
              id="q-bd"
              class="input"
              type="number"
              name="backoffDelayMs"
              [(ngModel)]="model.backoffDelayMs"
              min="0"
              required
            />
          </div>
          <div>
            <label class="label" for="q-bmax">Max delay (ms)</label>
            <input
              id="q-bmax"
              class="input"
              type="number"
              name="backoffMaxDelayMs"
              [(ngModel)]="model.backoffMaxDelayMs"
              min="0"
              required
            />
          </div>
        }
        <div>
          <label class="label" for="q-jit">Jitter (0–1)</label>
          <input
            id="q-jit"
            class="input"
            type="number"
            step="0.05"
            name="backoffJitter"
            [(ngModel)]="model.backoffJitter"
            min="0"
            max="1"
            required
          />
        </div>
      </fieldset>

      <fieldset class="grid gap-3 sm:grid-cols-4">
        <legend class="mb-2 text-xs font-semibold tracking-wide text-zinc-500 uppercase">
          Retention
        </legend>
        <div>
          <label class="label" for="q-rc">Keep completed (days)</label>
          <input
            id="q-rc"
            class="input"
            type="number"
            name="completedRetentionDays"
            [(ngModel)]="model.completedRetentionDays"
            min="1"
            required
          />
        </div>
        <div>
          <label class="label" for="q-rf">Keep failed (days)</label>
          <input
            id="q-rf"
            class="input"
            type="number"
            name="failedRetentionDays"
            [(ngModel)]="model.failedRetentionDays"
            min="1"
            required
          />
        </div>
      </fieldset>

      <div class="flex gap-2">
        <button class="btn-primary" type="submit" [disabled]="form.invalid || busy()">
          {{ queue() ? 'Save changes' : 'Create queue' }}
        </button>
        <button class="btn-secondary" type="button" (click)="cancelled.emit()">Cancel</button>
      </div>
    </form>
  `,
})
export class QueueForm {
  readonly applicationId = input<string>();
  readonly queue = input<Queue>();
  readonly saved = output<Queue>();
  readonly cancelled = output<void>();

  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  protected readonly busy = signal(false);
  protected model: FormModel = { ...DEFAULTS };

  constructor() {
    effect(() => {
      const q = this.queue();
      if (!q) return;
      this.model = {
        name: q.name,
        description: q.description ?? '',
        concurrency: q.concurrency,
        rateLimitMax: q.rateLimitMax,
        rateLimitDurationMs: q.rateLimitDurationMs,
        defaultMaxAttempts: q.defaultMaxAttempts,
        backoffType: q.backoffType,
        backoffDelayMs: q.backoffDelayMs,
        backoffMaxDelayMs: q.backoffMaxDelayMs,
        backoffJitter: q.backoffJitter,
        backoffCustomDelays: q.backoffCustomDelaysMs.join(', '),
        defaultTimeoutMs: q.defaultTimeoutMs,
        completedRetentionDays: q.completedRetentionDays,
        failedRetentionDays: q.failedRetentionDays,
      };
    });
  }

  protected async submit(): Promise<void> {
    const m = this.model;
    const body = {
      description: m.description || undefined,
      concurrency: m.concurrency,
      rateLimitMax: m.rateLimitMax || null,
      rateLimitDurationMs: m.rateLimitMax ? m.rateLimitDurationMs || 1000 : null,
      defaultMaxAttempts: m.defaultMaxAttempts,
      backoffType: m.backoffType,
      backoffDelayMs: m.backoffDelayMs,
      backoffMaxDelayMs: m.backoffMaxDelayMs,
      backoffJitter: m.backoffJitter,
      backoffCustomDelaysMs: m.backoffCustomDelays
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
        .map(Number)
        .filter((n) => Number.isFinite(n) && n >= 0),
      defaultTimeoutMs: m.defaultTimeoutMs,
      completedRetentionDays: m.completedRetentionDays,
      failedRetentionDays: m.failedRetentionDays,
    };

    this.busy.set(true);
    try {
      const existing = this.queue();
      const result = existing
        ? await this.api.patch<Queue>(`/queues/${existing.id}`, body)
        : await this.api.post<Queue>('/queues', {
            ...body,
            applicationId: this.applicationId(),
            name: m.name,
          });
      this.saved.emit(result);
    } catch (err) {
      this.ui.error(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
