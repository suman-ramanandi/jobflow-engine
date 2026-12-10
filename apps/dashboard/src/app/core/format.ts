import { Pipe, signal, type PipeTransform } from '@angular/core';

export function formatDuration(ms: number | null | undefined): string {
  if (ms === null || ms === undefined || Number.isNaN(ms)) return '—';
  if (ms < 1000) return `${Math.round(ms)} ms`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(ms < 10_000 ? 2 : 1)} s`;
  if (ms < 3_600_000) return `${Math.floor(ms / 60_000)}m ${Math.round((ms % 60_000) / 1000)}s`;
  return `${Math.floor(ms / 3_600_000)}h ${Math.round((ms % 3_600_000) / 60_000)}m`;
}

export function formatRelative(value: string | Date | null | undefined, now = Date.now()): string {
  if (!value) return '—';
  const diff = new Date(value).getTime() - now;
  const abs = Math.abs(diff);
  const units: [number, Intl.RelativeTimeFormatUnit][] = [
    [86_400_000, 'day'],
    [3_600_000, 'hour'],
    [60_000, 'minute'],
    [1000, 'second'],
  ];
  const fmt = new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' });
  // The clock only ticks every few seconds, so anything this close just reads as "now".
  if (abs < 5000) return fmt.format(0, 'second');
  for (const [size, unit] of units) {
    if (abs >= size || unit === 'second') return fmt.format(Math.round(diff / size), unit);
  }
  return '—';
}

export function formatNumber(n: number | null | undefined, digits = 0): string {
  if (n === null || n === undefined) return '—';
  return n.toLocaleString(undefined, { maximumFractionDigits: digits });
}

export function formatPercent(ratio: number | null | undefined): string {
  if (ratio === null || ratio === undefined) return '—';
  return `${(ratio * 100).toFixed(ratio > 0 && ratio < 0.1 ? 1 : 0)}%`;
}

@Pipe({ name: 'duration' })
export class DurationPipe implements PipeTransform {
  transform(ms: number | null | undefined): string {
    return formatDuration(ms);
  }
}

// One shared clock instead of Date.now() per check, so a value can't change between
// the two passes dev mode runs, and "5 seconds ago" keeps moving without user input.
const clock = signal(Date.now());
setInterval(() => clock.set(Date.now()), 5000);

@Pipe({ name: 'relative', pure: false })
export class RelativeTimePipe implements PipeTransform {
  transform(value: string | Date | null | undefined): string {
    return formatRelative(value, clock());
  }
}

@Pipe({ name: 'num' })
export class NumberPipe implements PipeTransform {
  transform(n: number | null | undefined, digits = 0): string {
    return formatNumber(n, digits);
  }
}

@Pipe({ name: 'percent' })
export class PercentPipe implements PipeTransform {
  transform(n: number | null | undefined): string {
    return formatPercent(n);
  }
}
