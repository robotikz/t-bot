import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScannerComponent } from './scanner.component';
import { ScannerService, SpotGridOpportunity, SpotGridResult } from './scanner.service';

const opportunity: SpotGridOpportunity = {
  symbol: 'BTC-USDC',
  exchange: 'OKX',
  quoteCoin: 'USDC',
  price: 100,
  turnover24h: 30000,
  range: {
    low: 90,
    high: 110,
    widthPercent: 8,
    positionPercent: 10,
    priceVsRange: 'WITHIN_RANGE',
    zone: 'LOW',
    startTime: '2026-12-24T09:00:00Z',
    durationMs: 10800000,
    touchesLow: 2,
    touchesHigh: 3,
    insidePercent: 90,
    driftPercent: 1,
    expansionPercent: 2,
    stability: 'STABLE',
    stabilityReasons: ['TEST_STABILITY'],
    category: 'PREFERRED',
  },
  gridProfit: {
    state: 'UNKNOWN',
    spacingPercent: null,
    buyPrice: null,
    sellPrice: null,
    buyFeeRate: null,
    sellFeeRate: null,
    netCycleReturnPercent: null,
    minimumOrderWarning: null,
    assumptions: ['Fees unavailable'],
  },
  breakout: { downsideRisk: false, upsideConfirmed: false, observations: [] },
  status: 'READY_TO_LAUNCH',
  reasons: ['TEST_REASON'],
  timestamps: {
    assessedAt: '2026-12-24T12:34:56.123Z',
    tickerAt: '2026-12-24T12:34:00Z',
    candle15mAt: null,
    candle5mAt: null,
  },
  warnings: [],
};
const result: SpotGridResult = {
  generatedAt: '2026-12-24T12:35:00Z',
  count: 3,
  total: 3,
  opportunities: [
    opportunity,
    {
      ...opportunity,
      symbol: 'ETH-USDC',
      range: { ...opportunity.range!, widthPercent: 8.01, category: 'WIDE', zone: 'MID', stability: 'DEVELOPING' },
      status: 'DOWNSIDE_RISK',
      gridProfit: { ...opportunity.gridProfit, state: 'ESTIMATED', netCycleReturnPercent: 0.3 },
    },
    { ...opportunity, symbol: 'SOL-USDC', range: null, status: 'WAIT_RANGE' },
  ],
  unresolvedSymbols: [],
  warnings: [],
};

describe('spot grid scanner', () => {
  let api: { getSpotGridOpportunities: ReturnType<typeof vi.fn> };
  beforeEach(async () => {
    api = { getSpotGridOpportunities: vi.fn(() => of(result)) };
    await TestBed.configureTestingModule({ imports: [ScannerComponent], providers: [{ provide: ScannerService, useValue: api }] }).compileComponents();
  });

  it('loads all opportunities in backend order, including missing ranges', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    expect(api.getSpotGridOpportunities).toHaveBeenCalledWith({ minTurnover: 25000, limit: 100 });
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'SOL-USDC']);
    expect(fixture.nativeElement.textContent).toContain('2026-12-24 12:34:56.123');
    expect(fixture.nativeElement.textContent).not.toContain('Score');
    expect(fixture.nativeElement.textContent).not.toContain('X-Perps');
    fixture.destroy();
  });

  it('filters backend categories, exact width boundary, zones and statuses', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    const c = fixture.componentInstance;
    c.filter = 'PREFERRED';
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC']);
    c.filter = 'WIDE';
    expect(c.visible.map((x) => x.symbol)).toEqual(['ETH-USDC']);
    c.filter = 'LOW';
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC']);
    c.filter = 'READY';
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC']);
    c.filter = 'DOWNSIDE';
    expect(c.visible.map((x) => x.symbol)).toEqual(['ETH-USDC']);
    fixture.destroy();
  });

  it('sorts backend values with missing values last in both directions', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    const c = fixture.componentInstance;
    c.sortBy('width');
    expect(c.visible.map((x) => x.symbol)).toEqual(['ETH-USDC', 'BTC-USDC', 'SOL-USDC']);
    c.sortBy('width');
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'SOL-USDC']);
    c.sortBy('profit');
    expect(c.visible[0].symbol).toBe('ETH-USDC');
    c.sortBy('status');
    expect(c.visible[0].symbol).toBe('BTC-USDC');
    c.sortBy('stability');
    expect(c.visible[0].symbol).toBe('BTC-USDC');
    c.sortBy('duration');
    expect(c.visible[2].symbol).toBe('SOL-USDC');
    fixture.destroy();
  });

  it('shows reasons, fee assumptions and only accepts exact OKX spot symbols for charts', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    const c = fixture.componentInstance;
    c.toggleDetails(opportunity);
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('TEST_REASON');
    expect(fixture.nativeElement.textContent).toContain('Fees unavailable');
    expect(c.canChart(opportunity)).toBe(true);
    expect(c.canChart({ ...opportunity, symbol: 'BTCUSDC' })).toBe(false);
    expect(c.canChart({ ...opportunity, exchange: 'BYBIT' })).toBe(false);
    fixture.destroy();
  });

  it('renders loading, unresolved, empty, and error states and ignores stale requests', () => {
    const first = new Subject<SpotGridResult>();
    const second = new Subject<SpotGridResult>();
    api.getSpotGridOpportunities.mockReturnValueOnce(first).mockReturnValueOnce(second).mockReturnValueOnce(throwError(() => new Error()));
    const fixture = TestBed.createComponent(ScannerComponent);
    const c = fixture.componentInstance;
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('Loading spot');
    c.scan();
    first.next(result);
    expect(c.state).toBe('loading');
    second.next({
      ...result,
      count: 0,
      total: 0,
      opportunities: [],
      unresolvedSymbols: [{ symbol: 'BTC-USDC', reasonCode: 'MISSING', detail: 'MISSING' }],
    });
    fixture.detectChanges();
    expect(c.state).toBe('empty');
    expect(fixture.nativeElement.textContent).toContain('MISSING');
    c.scan();
    fixture.detectChanges();
    expect(c.state).toBe('error');
    expect(fixture.nativeElement.textContent).toContain('Unable to load');
    fixture.destroy();
  });
});
