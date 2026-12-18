import { CommonModule } from '@angular/common';
import { ComponentFixture, TestBed } from '@angular/core/testing';
import { ReactiveFormsModule } from '@angular/forms';
import { MatSelect } from '@angular/material/select';
import { By } from '@angular/platform-browser';
import { Subject, of, throwError } from 'rxjs';
import { vi } from 'vitest';
import { TradingApiService } from './trading-api.service';
import { TradingComponent } from './trading.component';

describe('TradingComponent', () => {
  let fixture: ComponentFixture<TradingComponent>;
  let component: TradingComponent;
  const backtestResult = {
    config: {
      brokerId: 'bybit',
      symbol: 'BTCUSDT',
      timeframe: 'H1',
      strategyId: 'ema-crossover',
      startTime: '2026-01-01T00:00:00.000Z',
      endTime: '2026-01-02T00:00:00.000Z',
      initialCapital: 1000,
      feeRate: 0.001,
    },
    trades: [],
    equityCurve: [{ timestamp: new Date('2026-01-01T00:59:59.999Z'), equity: 1000 }],
    metrics: {
      initialCapital: 1000,
      finalCapital: 1000,
      netProfit: 0,
      netProfitPercent: 0,
      totalTrades: 0,
      winningTrades: 0,
      losingTrades: 0,
      winRate: null,
      grossProfit: 0,
      grossLoss: 0,
      averageTrade: null,
      averageWinningTrade: null,
      averageLosingTrade: null,
      maxDrawdown: 0,
    },
    signals: [
      {
        strategyId: 'ema-crossover',
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        type: 'BUY' as const,
        timestamp: '2026-01-01T00:59:59.999Z',
        price: 100,
        reason: 'planned',
        indicators: { emaFast: 101, emaSlow: 99 },
      },
    ],
  };
  const apiService = {
    getBrokers: () => of([{ id: 'bybit', name: 'Bybit', type: 'crypto_exchange', capabilities: ['market_data'] }]),
    getStrategies: () => of([{ id: 'ema-crossover', name: 'EMA Crossover', description: 'Signals' }]),
    getMarkets: () => of([{ symbol: 'BTCUSDT' }]),
    getCandles: () =>
      of([
        {
          symbol: 'BTCUSDT',
          timeframe: 'H1',
          openTime: '2026-01-01T00:00:00.000Z',
          closeTime: '2026-01-01T00:59:59.999Z',
          open: 100,
          high: 101,
          low: 99,
          close: 100,
          volume: 1,
          isClosed: true,
        },
      ]),
    runBacktest: () => of(backtestResult),
  };

  beforeEach(async () => {
    await TestBed.configureTestingModule({
      imports: [CommonModule, ReactiveFormsModule, TradingComponent],
      providers: [{ provide: TradingApiService, useValue: apiService }],
    }).compileComponents();

    fixture = TestBed.createComponent(TradingComponent);
    component = fixture.componentInstance;
  });

  afterEach(() => {
    fixture.destroy();
    document.documentElement.removeAttribute('data-theme');
  });

  it('creates the page and validates the backtest form', () => {
    fixture.detectChanges();

    expect(component).toBeTruthy();
    component.form.controls.initialCapital.setValue(0);
    component.runBacktest();

    expect(component.errorMessage).toContain('Please fix the trading configuration');
  });

  it('renders API errors', () => {
    const failingService = {
      ...apiService,
      getBrokers: () => throwError(() => new Error('API error')),
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [CommonModule, ReactiveFormsModule, TradingComponent],
      providers: [{ provide: TradingApiService, useValue: failingService }],
    });

    const failingFixture = TestBed.createComponent(TradingComponent);
    failingFixture.detectChanges();

    expect(failingFixture.componentInstance.errorMessage).toContain('API error');
  });

  it('renders a successful no-trades backtest result', () => {
    fixture.detectChanges();
    component.candles = [
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        openTime: '2026-01-01T00:00:00.000Z',
        closeTime: '2026-01-01T00:59:59.999Z',
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 1,
      },
    ];
    component.result = backtestResult as any;
    fixture.detectChanges();

    expect(component.result?.metrics.totalTrades).toBe(0);
    expect(component.metricCards).toHaveLength(8);
    expect(component.result?.trades).toEqual([]);
  });

  it('shows loading state while a backtest request is in flight', () => {
    const candles$ = new Subject<any[]>();
    const result$ = new Subject<any>();
    const loadingService = {
      ...apiService,
      getCandles: () => candles$,
      runBacktest: () => result$,
    };

    TestBed.resetTestingModule();
    TestBed.configureTestingModule({
      imports: [CommonModule, ReactiveFormsModule, TradingComponent],
      providers: [{ provide: TradingApiService, useValue: loadingService }],
    });

    const loadingFixture = TestBed.createComponent(TradingComponent);
    const loadingComponent = loadingFixture.componentInstance;
    vi.spyOn(loadingComponent as any, 'renderCharts').mockImplementation(() => undefined);
    loadingFixture.detectChanges();

    loadingComponent.runBacktest();
    loadingFixture.detectChanges();
    expect(loadingComponent.isRunningBacktest).toBe(true);

    candles$.next([]);
    candles$.complete();
    result$.next(backtestResult);
    result$.complete();
  });

  it('maps candles and signal markers for chart rendering deterministically', () => {
    fixture.detectChanges();

    const candleData = (component as any).toCandleSeries([
      {
        symbol: 'BTCUSDT',
        timeframe: 'H1',
        openTime: '2026-01-01T00:00:00.000Z',
        closeTime: '2026-01-01T00:59:59.999Z',
        open: 100,
        high: 101,
        low: 99,
        close: 100,
        volume: 1,
      },
    ]);
    const markers = (component as any).toMarkers(backtestResult.signals);

    expect(candleData).toHaveLength(1);
    expect(markers).toEqual([
      expect.objectContaining({ text: 'BUY', position: 'belowBar' }),
    ]);
  });

  it('uses the root theme for initial chart colors and scoped select overlays', () => {
    document.documentElement.setAttribute('data-theme', 'dark');
    fixture.detectChanges();

    expect((component as any).chartThemeOptions().layout.textColor).toBe('#cbd5e1');
    expect((component as any).toMarkers(backtestResult.signals)[0].color).toBe('#4ade80');
    const selects = fixture.debugElement.queryAll(By.directive(MatSelect));
    expect(selects).toHaveLength(3);
    for (const select of selects) expect(select.componentInstance.panelClass).toBe('trading-select-panel');

    document.documentElement.removeAttribute('data-theme');
    expect((component as any).chartThemeOptions().layout.textColor).toBe('#334155');
    expect((component as any).toMarkers(backtestResult.signals)[0].color).toBe('#16a34a');
  });

  it('scopes dark Material colors to the trading select overlay', async () => {
    fixture.detectChanges();
    const select = fixture.debugElement.query(By.directive(MatSelect)).componentInstance as MatSelect;
    select.open();
    fixture.detectChanges();
    await fixture.whenStable();
    const panel = document.querySelector<HTMLElement>('.trading-select-panel');
    expect(panel).not.toBeNull();

    document.documentElement.setAttribute('data-theme', 'dark');
    expect(getComputedStyle(panel!).getPropertyValue('--mat-sys-surface-container').trim()).toBe('#1e293b');
    document.documentElement.removeAttribute('data-theme');
    expect(getComputedStyle(panel!).getPropertyValue('--mat-sys-surface-container').trim()).not.toBe('#1e293b');
    select.close();
  });

  it('updates existing charts, series and markers on theme changes and cleans up', async () => {
    fixture.detectChanges();
    await Promise.resolve(); // Let the initial chart render finish.
    const chart = () => ({ applyOptions: vi.fn(), remove: vi.fn() });
    const main = chart();
    const indicator = chart();
    const equity = chart();
    const candle = { applyOptions: vi.fn() };
    const fast = { applyOptions: vi.fn() };
    const slow = { applyOptions: vi.fn() };
    const rsi = { applyOptions: vi.fn() };
    const equitySeries = { applyOptions: vi.fn() };
    const markers = { setMarkers: vi.fn() };
    Object.assign(component as any, {
      mainChart: main, indicatorChart: indicator, equityChart: equity,
      mainChartSeries: candle, emaFastSeries: fast, emaSlowSeries: slow, rsiSeries: rsi, equitySeries, markers,
      result: backtestResult,
    });

    document.documentElement.setAttribute('data-theme', 'dark');
    await Promise.resolve();
    for (const instance of [main, indicator, equity]) {
      expect(instance.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
        layout: expect.objectContaining({ textColor: '#cbd5e1' }),
        timeScale: { borderColor: '#475569' },
      }));
    }
    expect(candle.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({ upColor: '#4ade80', downColor: '#f87171' }));
    expect(fast.applyOptions).toHaveBeenLastCalledWith({ color: '#a5b4fc' });
    expect(slow.applyOptions).toHaveBeenLastCalledWith({ color: '#fbbf24' });
    expect(rsi.applyOptions).toHaveBeenLastCalledWith({ color: '#c4b5fd' });
    expect(equitySeries.applyOptions).toHaveBeenLastCalledWith({ color: '#5eead4' });
    expect(markers.setMarkers).toHaveBeenLastCalledWith([expect.objectContaining({ color: '#4ade80' })]);

    document.documentElement.removeAttribute('data-theme');
    await Promise.resolve();
    expect(main.applyOptions).toHaveBeenLastCalledWith(expect.objectContaining({
      layout: expect.objectContaining({ textColor: '#334155' }),
    }));
    expect(markers.setMarkers).toHaveBeenLastCalledWith([expect.objectContaining({ color: '#16a34a' })]);

    fixture.destroy();
    document.documentElement.setAttribute('data-theme', 'dark');
    await Promise.resolve();
    expect(main.applyOptions).toHaveBeenCalledTimes(2);
    expect(main.remove).toHaveBeenCalledOnce();
    expect(indicator.remove).toHaveBeenCalledOnce();
    expect(equity.remove).toHaveBeenCalledOnce();
  });
});
