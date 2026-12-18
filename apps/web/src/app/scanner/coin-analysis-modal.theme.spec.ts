import { TestBed } from '@angular/core/testing';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoinAnalysisModalComponent } from './coin-analysis-modal.component';
import { ScannerService } from './scanner.service';

describe('CoinAnalysisModalComponent chart theme', () => {
  afterEach(() => {
    document.documentElement.removeAttribute('data-theme');
    TestBed.resetTestingModule();
  });

  it('updates both charts on theme changes and disconnects on destroy', async () => {
    await TestBed.configureTestingModule({
      imports: [CoinAnalysisModalComponent],
      providers: [{ provide: ScannerService, useValue: {} }],
    }).compileComponents();

    const fixture = TestBed.createComponent(CoinAnalysisModalComponent);
    const component = fixture.componentInstance;
    const chart1h = { applyOptions: vi.fn(), remove: vi.fn() };
    const chart15m = { applyOptions: vi.fn(), remove: vi.fn() };
    component.ngAfterViewInit();
    component.chart1h = chart1h;
    component.chart15m = chart15m;

    document.documentElement.setAttribute('data-theme', 'dark');
    await Promise.resolve();
    for (const chart of [chart1h, chart15m]) {
      expect(chart.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
        layout: { background: { color: '#0f172a' }, textColor: '#e2e8f0' },
        grid: { vertLines: { color: '#334155' }, horzLines: { color: '#334155' } },
      }));
    }

    document.documentElement.removeAttribute('data-theme');
    await Promise.resolve();
    expect(chart1h.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
      layout: { background: { color: '#fff' }, textColor: '#333' },
      grid: { vertLines: { color: '#D6DCDE' }, horzLines: { color: '#D6DCDE' } },
    }));
    expect(chart15m.applyOptions).toHaveBeenCalledTimes(2);

    component.ngOnDestroy();
    document.documentElement.setAttribute('data-theme', 'dark');
    await Promise.resolve();
    expect(chart1h.applyOptions).toHaveBeenCalledTimes(2);
    expect(chart15m.applyOptions).toHaveBeenCalledTimes(2);
  });
});
