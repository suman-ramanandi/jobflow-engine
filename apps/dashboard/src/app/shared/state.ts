import { Component, input, output } from '@angular/core';

/** Loading, error and empty states, so every list looks the same while it isn't a list yet. */
@Component({
  selector: 'app-state',
  template: `
    @if (loading()) {
      <div class="flex items-center justify-center gap-2 py-12 text-sm text-zinc-500">
        <span
          class="size-4 animate-spin rounded-full border-2 border-zinc-300 border-t-indigo-500"
        ></span>
        Loading…
      </div>
    } @else if (error()) {
      <div class="flex flex-col items-center gap-3 py-12 text-center">
        <p class="text-sm text-red-600 dark:text-red-400">{{ error() }}</p>
        <button class="btn-secondary" (click)="retry.emit()">Try again</button>
      </div>
    } @else if (empty()) {
      <div class="flex flex-col items-center gap-1 py-12 text-center">
        <p class="text-sm font-medium">{{ emptyTitle() }}</p>
        <p class="muted max-w-sm text-sm">{{ emptyHint() }}</p>
        <ng-content />
      </div>
    }
  `,
})
export class StateView {
  readonly loading = input(false);
  readonly error = input<string | null>(null);
  readonly empty = input(false);
  readonly emptyTitle = input('Nothing here yet');
  readonly emptyHint = input('');
  readonly retry = output<void>();
}
