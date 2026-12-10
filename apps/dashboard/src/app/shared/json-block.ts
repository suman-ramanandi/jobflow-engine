import { Component, computed, input, signal } from '@angular/core';

@Component({
  selector: 'app-json',
  template: `
    <div class="relative">
      <button class="btn-ghost absolute top-2 right-2 px-2 py-0.5 text-xs" (click)="copy()">
        {{ copied() ? 'Copied' : 'Copy' }}
      </button>
      <pre
        class="max-h-96 overflow-auto rounded-lg bg-zinc-950 p-4 font-mono text-xs leading-relaxed text-zinc-100"
        >{{ text() }}</pre>
    </div>
  `,
})
export class JsonBlock {
  readonly value = input<unknown>();
  readonly raw = input<string | null>(null);
  readonly copied = signal(false);
  readonly text = computed(() => this.raw() ?? JSON.stringify(this.value(), null, 2) ?? 'null');

  async copy(): Promise<void> {
    await navigator.clipboard.writeText(this.text());
    this.copied.set(true);
    setTimeout(() => this.copied.set(false), 1500);
  }
}
