import { Component, input } from '@angular/core';
import { Activity, LucideAngularModule } from 'lucide-angular';

@Component({
  selector: 'app-auth-layout',
  imports: [LucideAngularModule],
  template: `
    <div class="flex min-h-screen items-center justify-center p-4">
      <div class="w-full max-w-sm">
        <div class="mb-8 flex flex-col items-center gap-3">
          <div class="grid size-10 place-items-center rounded-xl bg-indigo-600 text-white">
            <lucide-icon [img]="icon" [size]="20" />
          </div>
          <h1 class="text-lg font-semibold">{{ title() }}</h1>
        </div>
        <div class="card p-6"><ng-content /></div>
      </div>
    </div>
  `,
})
export class AuthLayout {
  readonly title = input.required<string>();
  protected readonly icon = Activity;
}
