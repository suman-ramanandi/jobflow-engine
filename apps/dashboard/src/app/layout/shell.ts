import { Component, inject, signal } from '@angular/core';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import {
  Activity,
  AppWindow,
  CalendarClock,
  Cpu,
  Inbox,
  LayoutDashboard,
  ListChecks,
  LogOut,
  LucideAngularModule,
  Menu,
  Moon,
  Settings,
  Skull,
  Sun,
  X,
} from 'lucide-angular';
import { errorMessage } from '../core/api.service';
import { AuthService } from '../core/auth.service';
import { EventsService } from '../core/events.service';
import { ThemeService, UiService } from '../core/ui.service';

@Component({
  selector: 'app-shell',
  imports: [RouterOutlet, RouterLink, RouterLinkActive, LucideAngularModule],
  template: `
    <div class="flex min-h-screen">
      <!-- Sidebar -->
      <aside
        class="fixed inset-y-0 left-0 z-40 flex w-60 flex-col border-r border-zinc-200 bg-white transition-transform lg:translate-x-0 dark:border-zinc-800 dark:bg-zinc-900"
        [class.-translate-x-full]="!menuOpen()"
      >
        <div
          class="flex h-14 items-center gap-2 border-b border-zinc-200 px-4 dark:border-zinc-800"
        >
          <div class="grid size-7 place-items-center rounded-lg bg-indigo-600 text-white">
            <lucide-icon [img]="icons.Activity" [size]="16" />
          </div>
          <span class="font-semibold tracking-tight">JobFlow</span>
          <button
            class="btn-ghost ml-auto p-1 lg:hidden"
            (click)="menuOpen.set(false)"
            aria-label="Close menu"
          >
            <lucide-icon [img]="icons.X" [size]="18" />
          </button>
        </div>

        <nav class="flex-1 space-y-0.5 overflow-y-auto p-3">
          @for (item of nav; track item.path) {
            <a
              [routerLink]="item.path"
              routerLinkActive="bg-zinc-100 text-zinc-900 dark:bg-zinc-800 dark:text-white"
              [routerLinkActiveOptions]="{ exact: item.path === '/' }"
              (click)="menuOpen.set(false)"
              class="flex items-center gap-2.5 rounded-lg px-2.5 py-1.5 text-sm font-medium text-zinc-600 hover:bg-zinc-50 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800/60 dark:hover:text-zinc-100"
            >
              <lucide-icon [img]="item.icon" [size]="16" />
              {{ item.label }}
            </a>
          }
        </nav>

        <div class="border-t border-zinc-200 p-3 dark:border-zinc-800">
          <div
            class="mb-2 flex items-center gap-2 px-1 text-xs"
            [title]="events.connected() ? 'Receiving live updates' : 'Live updates disconnected'"
          >
            <span
              class="size-2 rounded-full"
              [class]="events.connected() ? 'bg-emerald-500' : 'bg-zinc-400'"
            ></span>
            <span class="muted">{{ events.connected() ? 'Live' : 'Offline' }}</span>
          </div>
          <div class="flex items-center gap-2 px-1">
            <div
              class="grid size-8 place-items-center rounded-full bg-zinc-200 text-xs font-semibold dark:bg-zinc-700"
            >
              {{ initials() }}
            </div>
            <div class="min-w-0 flex-1">
              <p class="truncate text-sm font-medium">{{ auth.me()?.user?.name }}</p>
              <p class="muted truncate text-xs">{{ auth.role()?.toLowerCase() }}</p>
            </div>
            <button
              class="btn-ghost p-1.5"
              (click)="auth.logout()"
              title="Sign out"
              aria-label="Sign out"
            >
              <lucide-icon [img]="icons.LogOut" [size]="16" />
            </button>
          </div>
        </div>
      </aside>

      @if (menuOpen()) {
        <div class="fixed inset-0 z-30 bg-black/30 lg:hidden" (click)="menuOpen.set(false)"></div>
      }

      <div class="flex min-w-0 flex-1 flex-col lg:pl-60">
        <!-- Top bar -->
        <header
          class="sticky top-0 z-20 flex h-14 items-center gap-3 border-b border-zinc-200 bg-white/80 px-4 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/80"
        >
          <button
            class="btn-ghost p-1.5 lg:hidden"
            (click)="menuOpen.set(true)"
            aria-label="Open menu"
          >
            <lucide-icon [img]="icons.Menu" [size]="18" />
          </button>

          @if ((auth.me()?.organizations?.length ?? 0) > 1) {
            <select
              class="input w-auto py-1"
              [value]="auth.me()?.organizationId"
              (change)="switchOrg($any($event.target).value)"
              aria-label="Organization"
            >
              @for (org of auth.me()?.organizations; track org.id) {
                <option [value]="org.id">{{ org.name }}</option>
              }
            </select>
          } @else {
            <span class="text-sm font-medium">{{ auth.organization()?.name }}</span>
          }

          <div class="ml-auto flex items-center gap-1">
            <button
              class="btn-ghost p-1.5"
              (click)="theme.toggle()"
              [attr.aria-label]="theme.dark() ? 'Light theme' : 'Dark theme'"
            >
              <lucide-icon [img]="theme.dark() ? icons.Sun : icons.Moon" [size]="18" />
            </button>
          </div>
        </header>

        <main class="mx-auto w-full max-w-7xl flex-1 p-4 sm:p-6">
          <router-outlet />
        </main>
      </div>
    </div>

    <!-- Toasts -->
    <div class="fixed right-4 bottom-4 z-50 flex w-80 flex-col gap-2">
      @for (toast of ui.toasts(); track toast.id) {
        <div
          class="card flex items-start gap-2 p-3 text-sm shadow-lg"
          [class.border-red-300]="toast.kind === 'error'"
          [class.dark:border-red-800]="toast.kind === 'error'"
          role="status"
        >
          <span
            class="flex-1"
            [class.text-red-700]="toast.kind === 'error'"
            [class.dark:text-red-400]="toast.kind === 'error'"
          >
            {{ toast.message }}
          </span>
          <button
            class="muted hover:text-zinc-900 dark:hover:text-white"
            (click)="ui.dismiss(toast.id)"
            aria-label="Dismiss"
          >
            <lucide-icon [img]="icons.X" [size]="14" />
          </button>
        </div>
      }
    </div>

    <!-- Confirm dialog -->
    @if (ui.confirmRequest(); as req) {
      <div
        class="fixed inset-0 z-50 grid place-items-center bg-black/40 p-4"
        (click)="req.resolve(false)"
      >
        <div
          class="card w-full max-w-md p-5 shadow-xl"
          (click)="$event.stopPropagation()"
          role="dialog"
          aria-modal="true"
        >
          <h2 class="text-base font-semibold">{{ req.title }}</h2>
          <p class="muted mt-2 text-sm">{{ req.message }}</p>
          <div class="mt-5 flex justify-end gap-2">
            <button class="btn-secondary" (click)="req.resolve(false)">Cancel</button>
            <button [class]="req.danger ? 'btn-danger' : 'btn-primary'" (click)="req.resolve(true)">
              {{ req.confirmLabel }}
            </button>
          </div>
        </div>
      </div>
    }
  `,
})
export class Shell {
  protected readonly auth = inject(AuthService);
  protected readonly events = inject(EventsService);
  protected readonly theme = inject(ThemeService);
  protected readonly ui = inject(UiService);
  protected readonly menuOpen = signal(false);
  protected readonly icons = { Activity, X, Menu, Sun, Moon, LogOut };

  protected readonly nav = [
    { path: '/', label: 'Dashboard', icon: LayoutDashboard },
    { path: '/applications', label: 'Applications', icon: AppWindow },
    { path: '/queues', label: 'Queues', icon: Inbox },
    { path: '/jobs', label: 'Jobs', icon: ListChecks },
    { path: '/workers', label: 'Workers', icon: Cpu },
    { path: '/schedules', label: 'Schedules', icon: CalendarClock },
    { path: '/dead-letter', label: 'Dead letter', icon: Skull },
    { path: '/settings', label: 'Settings', icon: Settings },
  ];

  protected initials(): string {
    const name = this.auth.me()?.user.name ?? '';
    return name
      .split(/\s+/)
      .map((p) => p[0])
      .join('')
      .slice(0, 2)
      .toUpperCase();
  }

  protected async switchOrg(id: string): Promise<void> {
    try {
      await this.auth.switchOrganization(id);
    } catch (err) {
      this.ui.error(errorMessage(err));
    }
  }
}
