import {
  Component,
  type ElementRef,
  afterNextRender,
  effect,
  inject,
  input,
  viewChild,
  DestroyRef,
} from '@angular/core';
import {
  ArcElement,
  BarController,
  BarElement,
  CategoryScale,
  Chart,
  type ChartConfiguration,
  type ChartType,
  DoughnutController,
  Filler,
  Legend,
  LinearScale,
  LineController,
  LineElement,
  PointElement,
  Tooltip,
} from 'chart.js';
import { ThemeService } from '../core/ui.service';

Chart.register(
  LineController,
  LineElement,
  PointElement,
  BarController,
  BarElement,
  DoughnutController,
  ArcElement,
  CategoryScale,
  LinearScale,
  Filler,
  Tooltip,
  Legend,
);

@Component({
  selector: 'app-chart',
  template: `<div class="relative" [style.height.px]="height()"><canvas #canvas></canvas></div>`,
})
export class ChartView {
  readonly type = input.required<ChartType>();
  readonly data = input.required<ChartConfiguration['data']>();
  readonly options = input<ChartConfiguration['options']>({});
  readonly height = input(220);

  private readonly canvas = viewChild.required<ElementRef<HTMLCanvasElement>>('canvas');
  private readonly theme = inject(ThemeService);
  private chart?: Chart;

  constructor() {
    afterNextRender(() => this.render());
    effect(() => {
      const data = this.data();
      this.theme.dark();
      if (!this.chart) return;
      this.chart.data = data;
      this.applyTheme();
      this.chart.update('none');
    });
    inject(DestroyRef).onDestroy(() => this.chart?.destroy());
  }

  private render(): void {
    this.chart = new Chart(this.canvas().nativeElement, {
      type: this.type(),
      data: this.data(),
      options: {
        responsive: true,
        maintainAspectRatio: false,
        animation: false,
        interaction: { mode: 'index', intersect: false },
        plugins: { legend: { labels: { boxWidth: 10, boxHeight: 10, usePointStyle: true } } },
        ...this.options(),
      },
    });
    this.applyTheme();
    this.chart.update('none');
  }

  private applyTheme(): void {
    if (!this.chart) return;
    const dark = this.theme.dark();
    const text = dark ? '#a1a1aa' : '#52525b';
    const grid = dark ? 'rgba(63,63,70,0.5)' : 'rgba(228,228,231,0.9)';
    Chart.defaults.color = text;
    const scales = this.chart.options.scales ?? {};
    for (const scale of Object.values(scales)) {
      if (!scale) continue;
      scale.grid = { ...scale.grid, color: grid };
      scale.ticks = { ...scale.ticks, color: text };
    }
    const legend = this.chart.options.plugins?.legend;
    if (legend?.labels) legend.labels.color = text;
  }
}
