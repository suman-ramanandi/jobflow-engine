import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { Router, RouterLink } from '@angular/router';
import { Api, errorMessage } from '../../core/api.service';
import { AuthService } from '../../core/auth.service';
import { RelativeTimePipe } from '../../core/format';
import type { Application } from '../../core/models';
import { UiService } from '../../core/ui.service';
import { StateView } from '../../shared/state';

@Component({
  selector: 'app-applications-list',
  imports: [RouterLink, FormsModule, StateView, RelativeTimePipe],
  template: `
    <div class="mb-6 flex items-center gap-3">
      <div>
        <h1 class="page-title">Applications</h1>
        <p class="muted text-sm">Each application owns its queues and API keys.</p>
      </div>
      @if (auth.can('DEVELOPER')) {
        <button class="btn-primary ml-auto" (click)="creating.set(!creating())">
          New application
        </button>
      }
    </div>

    @if (creating()) {
      <form class="card mb-6 grid gap-3 p-4 sm:grid-cols-3" (ngSubmit)="create()" #form="ngForm">
        <div>
          <label class="label" for="app-name">Name</label>
          <input
            id="app-name"
            class="input"
            name="name"
            [(ngModel)]="name"
            required
            minlength="2"
            maxlength="100"
          />
        </div>
        <div class="sm:col-span-2">
          <label class="label" for="app-desc">Description</label>
          <input
            id="app-desc"
            class="input"
            name="description"
            [(ngModel)]="description"
            maxlength="500"
          />
        </div>
        <div class="flex gap-2 sm:col-span-3">
          <button class="btn-primary" type="submit" [disabled]="form.invalid || busy()">
            Create
          </button>
          <button class="btn-secondary" type="button" (click)="creating.set(false)">Cancel</button>
        </div>
      </form>
    }

    <div class="card overflow-hidden">
      <app-state
        [loading]="loading()"
        [error]="error()"
        [empty]="!loading() && !error() && apps().length === 0"
        emptyTitle="No applications yet"
        emptyHint="Create an application, add a queue, then generate an API key to start submitting jobs."
        (retry)="load()"
      />
      @if (apps().length) {
        <div class="overflow-x-auto">
          <table class="table">
            <thead>
              <tr>
                <th>Name</th>
                <th>Slug</th>
                <th>Queues</th>
                <th>Active keys</th>
                <th>Created</th>
              </tr>
            </thead>
            <tbody>
              @for (app of apps(); track app.id) {
                <tr class="cursor-pointer" (click)="router.navigate(['/applications', app.id])">
                  <td>
                    <a
                      [routerLink]="['/applications', app.id]"
                      class="font-medium hover:underline"
                      >{{ app.name }}</a
                    >
                    @if (app.description) {
                      <p class="muted truncate text-xs">{{ app.description }}</p>
                    }
                  </td>
                  <td>
                    <code class="font-mono text-xs">{{ app.slug }}</code>
                  </td>
                  <td class="tabular-nums">{{ app._count?.queues ?? 0 }}</td>
                  <td class="tabular-nums">{{ app._count?.apiKeys ?? 0 }}</td>
                  <td class="muted">{{ app.createdAt | relative }}</td>
                </tr>
              }
            </tbody>
          </table>
        </div>
      }
    </div>
  `,
})
export class ApplicationsList {
  private readonly api = inject(Api);
  private readonly ui = inject(UiService);
  protected readonly auth = inject(AuthService);
  protected readonly router = inject(Router);
  protected readonly apps = signal<Application[]>([]);
  protected readonly loading = signal(true);
  protected readonly error = signal<string | null>(null);
  protected readonly creating = signal(false);
  protected readonly busy = signal(false);
  protected name = '';
  protected description = '';

  constructor() {
    void this.load();
  }

  async load(): Promise<void> {
    this.loading.set(true);
    try {
      this.apps.set(await this.api.get<Application[]>('/applications'));
      this.error.set(null);
    } catch (err) {
      this.error.set(errorMessage(err));
    } finally {
      this.loading.set(false);
    }
  }

  protected async create(): Promise<void> {
    this.busy.set(true);
    try {
      const app = await this.api.post<Application>('/applications', {
        name: this.name,
        description: this.description || undefined,
      });
      this.ui.toast(`Created ${app.name}`);
      await this.router.navigate(['/applications', app.id]);
    } catch (err) {
      this.ui.error(errorMessage(err));
    } finally {
      this.busy.set(false);
    }
  }
}
