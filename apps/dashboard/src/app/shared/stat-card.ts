import { Component, input } from '@angular/core';
import { RouterLink } from '@angular/router';

@Component({
  selector: 'app-stat',
  imports: [RouterLink],
  template: `
    <a
      class="card block p-4 transition-colors"
      [class.hover:border-indigo-300]="!!link()"
      [class.dark:hover:border-indigo-700]="!!link()"
      [routerLink]="link()"
      [queryParams]="query()"
    >
      <p class="muted text-xs font-medium">{{ label() }}</p>
      <p class="mt-1 text-2xl font-semibold tabular-nums" [class]="accent()">{{ value() }}</p>
      @if (hint()) {
        <p class="muted mt-0.5 text-xs">{{ hint() }}</p>
      }
    </a>
  `,
})
export class StatCard {
  readonly label = input.required<string>();
  readonly value = input.required<string | number>();
  readonly hint = input<string>('');
  readonly accent = input<string>('');
  readonly link = input<string | null>(null);
  readonly query = input<Record<string, string> | null>(null);
}
