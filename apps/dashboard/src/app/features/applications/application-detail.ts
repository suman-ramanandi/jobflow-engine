import { Component, inject, input, signal, effect } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { RelativeTimePipe } from '../../core/format';
import type { ApiKey, Application, Queue } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { StateView } from '../../shared/state';
import { StatusBadge } from '../../shared/status-badge';
import { QueueForm } from '../queues/queue-form';

@Component({
  selector: 'app-application-detail',
  imports: [RouterLink, FormsModule, StateView, StatusBadge, RelativeTimePipe, QueueForm],
  template: `
    <a routerLink="/applications" class="muted text-sm hover:underline">← Applications</a>
    <app-state [loading]="loading()" [error]="error()" (retry)="load()" />

    @if (app(); as a) {
      <div class="mt-2 mb-6 flex flex-wrap items-start gap-3">
        <div>
          <h1 class="page-title">{{ a.name }}</h1>
          <p class="muted text-sm">
            <code class="font-mono">{{ a.slug }}</code> ·
            <code class="font-mono text-xs">{{ a.id }}</code>
          </p>
        </div>
        @if (auth.can('ADMIN')) {
          <button class="btn-danger ml-auto" (click)="remove()">Delete application</button>
        }
      </div>

      <div class="grid gap-4 lg:grid-cols-3">
        <section class="card p-4">
          <h2 class="mb-3 text-sm font-semibold">Configuration</h2>
          <form class="space-y-3" (ngSubmit)="save()">
            <div>
              <label class="label" for="name">Name</label>
              <input
                id="name"
                class="input"
                name="name"
                [(ngModel)]="editName"
                [disabled]="!auth.can('DEVELOPER')"
                required
              />
            </div>
            <div>
              <label class="label" for="desc">Description</label>
              <textarea
                id="desc"
                class="input"
                rows="3"
                name="description"
                [(ngModel)]="editDescription"
                [disabled]="!auth.can('DEVELOPER')"
              ></textarea>
            </div>
            @if (auth.can('DEVELOPER')) {
              <button class="btn-primary" type="submit">Save</button>
            }
          </form>
        </section>

        <section class="card lg:col-span-2">
          <div class="flex items-center border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
            <h2 class="text-sm font-semibold">Queues</h2>
            @if (auth.can('DEVELOPER')) {
              <button class="btn-secondary ml-auto" (click)="addingQueue.set(!addingQueue())">
                Add queue
              </button>
            }
          </div>
          @if (addingQueue()) {
            <div class="border-b border-zinc-200 p-4 dark:border-zinc-800">
              <app-queue-form
                [applicationId]="a.id"
                (saved)="queueCreated($event)"
                (cancelled)="addingQueue.set(false)"
              />
            </div>
          }
          @if (queues().length) {
            <table class="table">
              <thead>
                <tr>
                  <th>Queue</th>
                  <th>State</th>
                  <th>Health</th>
                  <th>Waiting</th>
                  <th>Concurrency</th>
                </tr>
              </thead>
              <tbody>
                @for (q of queues(); track q.id) {
                  <tr>
                    <td>
                      <a [routerLink]="['/queues', q.id]" class="font-medium hover:underline">{{
                        q.name
                      }}</a>
                    </td>
                    <td><app-status [value]="q.status ?? 'active'" /></td>
                    <td><app-status [value]="q.health ?? 'healthy'" /></td>
                    <td class="tabular-nums">{{ q.stats?.counts?.WAITING ?? 0 }}</td>
                    <td class="tabular-nums">{{ q.concurrency }}</td>
                  </tr>
                }
              </tbody>
            </table>
          } @else {
            <p class="muted px-4 py-8 text-center text-sm">No queues yet.</p>
          }
        </section>
      </div>

      <section class="card mt-4">
        <div class="flex items-center border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
          <div>
            <h2 class="text-sm font-semibold">API keys</h2>
            <p class="muted text-xs">
              Keys can submit and manage jobs for this application only. They are shown once.
            </p>
          </div>
        </div>

        @if (auth.can('DEVELOPER')) {
          <form
            class="flex flex-wrap items-end gap-2 border-b border-zinc-200 p-4 dark:border-zinc-800"
            (ngSubmit)="createKey()"
          >
            <div>
              <label class="label" for="key-name">Key name</label>
              <input
                id="key-name"
                class="input"
                name="keyName"
                [(ngModel)]="keyName"
                placeholder="production"
                required
              />
            </div>
            <div>
              <label class="label" for="key-exp"
                >Expires <span class="muted">(optional)</span></label
              >
              <input
                id="key-exp"
                class="input"
                type="date"
                name="keyExpires"
                [(ngModel)]="keyExpires"
              />
            </div>
            <button class="btn-primary" type="submit" [disabled]="!keyName">Generate key</button>
          </form>
        }

        @if (newKey(); as k) {
          <div
            class="m-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm dark:border-amber-700 dark:bg-amber-500/10"
          >
            <p class="font-medium">Copy this key now. It won't be shown again.</p>
            <div class="mt-2 flex items-center gap-2">
              <code
                class="flex-1 overflow-x-auto rounded bg-white px-2 py-1 font-mono text-xs dark:bg-zinc-950"
                >{{ k }}</code
              >
              <button class="btn-secondary" (click)="copy(k)">Copy</button>
              <button class="btn-ghost" (click)="newKey.set(null)">Done</button>
            </div>
          </div>
        }

        @if (keys().length) {
          <div class="overflow-x-auto">
            <table class="table">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Prefix</th>
                  <th>Created</th>
                  <th>Last used</th>
                  <th>Expires</th>
                  <th>Status</th>
                  <th></th>
                </tr>
              </thead>
              <tbody>
                @for (k of keys(); track k.id) {
                  <tr>
                    <td class="font-medium">{{ k.name }}</td>
                    <td>
                      <code class="font-mono text-xs">jf_{{ k.prefix }}_…</code>
                    </td>
                    <td class="muted">
                      {{ k.createdAt | relative }}
                      @if (k.createdBy) {
                        · {{ k.createdBy.name }}
                      }
                    </td>
                    <td class="muted">{{ k.lastUsedAt | relative }}</td>
                    <td class="muted">{{ k.expiresAt ? (k.expiresAt | relative) : 'never' }}</td>
                    <td><app-status [value]="keyStatus(k)[0]" [text]="keyStatus(k)[1]" /></td>
                    <td class="text-right whitespace-nowrap">
                      @if (!k.revokedAt && auth.can('DEVELOPER')) {
                        <button class="btn-ghost text-xs" (click)="rotate(k)">Rotate</button>
                        <button class="btn-ghost text-xs text-red-600" (click)="revoke(k)">
                          Revoke
                        </button>
                      }
                    </td>
                  </tr>
                }
              </tbody>
            </table>
          </div>
        } @else {
          <p class="muted px-4 py-8 text-center text-sm">No API keys yet.</p>
        }
      </section>
    }
  `,
})
export class ApplicationDetail {
  readonly id = input.required<string>();
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  private readonly router = inject(Router);
  protected readonly auth = inject(AuthService);

  protected readonly app = signal<Application | null>(null);
  protected readonly queues = signal<Queue[]>([]);
  protected readonly keys = signal<ApiKey[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly newKey = signal<string | null>(null);
  protected readonly addingQueue = signal(false);
  protected editName = '';
  protected editDescription = '';
  protected keyName = '';
  protected keyExpires = '';

  constructor() {
    effect(() => {
      this.id();
      void this.load();
    });
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      const [app, queues, keys] = await Promise.all([
        this.api.get<Application>(`/applications/${this.id()}`),
        this.api.get<Queue[]>('/queues', { applicationId: this.id() }),
        this.api.get<ApiKey[]>(`/applications/${this.id()}/api-keys`),
      ]);
      this.app.set(app);
      this.queues.set(queues);
      this.keys.set(keys);
      this.editName = app.name;
      this.editDescription = app.description ?? '';
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async save(): Promise<void> {
    try {
      this.app.set(
        await this.api.patch<Application>(`/applications/${this.id()}`, {
          name: this.editName,
          description: this.editDescription,
        }),
      );
      this.ui.toast('Application updated');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async remove(): Promise<void> {
    const ok = await this.ui.confirm({
      title: 'Delete application?',
      message:
        'This deletes its queues, schedules, API keys and the full job history. It cannot be undone.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/applications/${this.id()}`);
      this.ui.toast('Application deleted');
      await this.router.navigateByUrl('/applications');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected queueCreated(queue: Queue): void {
    this.addingQueue.set(false);
    this.queues.update((list) => [...list, queue]);
    this.ui.toast(`Queue ${queue.name} created`);
  }

  protected async createKey(): Promise<void> {
    try {
      const key = await this.api.post<ApiKey>(`/applications/${this.id()}/api-keys`, {
        name: this.keyName,
        expiresAt: this.keyExpires ? new Date(this.keyExpires).toISOString() : undefined,
      });
      this.newKey.set(key.key ?? null);
      this.keyName = '';
      this.keyExpires = '';
      this.keys.update((list) => [key, ...list]);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async rotate(key: ApiKey): Promise<void> {
    const ok = await this.ui.confirm({
      title: `Rotate "${key.name}"?`,
      message:
        'A new key is generated. The old one keeps working for 24 hours so you can roll it out, then stops.',
      confirmLabel: 'Rotate',
    });
    if (!ok) return;
    try {
      const fresh = await this.api.post<ApiKey>(
        `/applications/${this.id()}/api-keys/${key.id}/rotate`,
        { gracePeriodSeconds: 86_400 },
      );
      this.newKey.set(fresh.key ?? null);
      this.keys.set(await this.api.get<ApiKey[]>(`/applications/${this.id()}/api-keys`));
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected async revoke(key: ApiKey): Promise<void> {
    const ok = await this.ui.confirm({
      title: `Revoke "${key.name}"?`,
      message: 'Anything using this key will get 401 errors immediately.',
      confirmLabel: 'Revoke',
      danger: true,
    });
    if (!ok) return;
    try {
      await this.api.delete(`/applications/${this.id()}/api-keys/${key.id}`);
      this.keys.set(await this.api.get<ApiKey[]>(`/applications/${this.id()}/api-keys`));
      this.ui.toast('Key revoked');
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }

  protected keyStatus(key: ApiKey): [string, string] {
    if (key.revokedAt) return ['CANCELLED', 'revoked'];
    if (key.expiresAt && new Date(key.expiresAt) < new Date()) return ['OFFLINE', 'expired'];
    return ['active', 'active'];
  }

  protected async copy(text: string): Promise<void> {
    await navigator.clipboard.writeText(text);
    this.ui.toast('Copied to clipboard');
  }
}
