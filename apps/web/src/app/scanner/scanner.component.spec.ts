import '@angular/compiler';
import { TestBed } from '@angular/core/testing';
import { Subject, of, throwError } from 'rxjs';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ScannerComponent } from './scanner.component';
import { ScannerService, SpotGridOpportunity, SpotGridResult } from './scanner.service';
import { MarketSelectionService } from '../market-selection.service';

const STORAGE_KEY = 'spot-grid-ui-settings:v1';

const createMemoryStorage = (): Storage => {
  const data = new Map<string, string>();
  return {
    get length() {
      return data.size;
    },
    clear() {
      data.clear();
    },
    getItem(key: string) {
      return data.has(key) ? data.get(key)! : null;
    },
    key(index: number) {
      return Array.from(data.keys())[index] ?? null;
    },
    removeItem(key: string) {
      data.delete(key);
    },
    setItem(key: string, value: string) {
      data.set(key, String(value));
    },
  };
};

const base: SpotGridOpportunity = {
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
    durationMs: 12 * 60 * 60_000,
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

const createResult = (): SpotGridResult => ({
  duration: '12h',
  generatedAt: '2026-12-24T12:35:00Z',
  count: 5,
  total: 5,
  opportunities: [
    base,
    {
      ...base,
      symbol: 'ETH-USDC',
      price: 90,
      turnover24h: 40000,
      status: 'DOWNSIDE_RISK',
      range: { ...base.range!, low: 80, high: 100, widthPercent: 8.01, positionPercent: 50, zone: 'MID', stability: 'DEVELOPING', durationMs: 6 * 60 * 60_000, category: 'WIDE' },
      gridProfit: { ...base.gridProfit, state: 'ESTIMATED', netCycleReturnPercent: 0.3 },
      timestamps: { ...base.timestamps, assessedAt: '2026-12-24T12:30:56.123Z' },
    },
    {
      ...base,
      symbol: 'SOL-USDC',
      price: 50,
      turnover24h: 10000,
      status: 'WAIT_RANGE',
      range: null,
      timestamps: { ...base.timestamps, assessedAt: '2026-12-24T12:20:56.123Z' },
    },
    {
      ...base,
      symbol: 'XRP-USDC',
      price: 80,
      turnover24h: 50000,
      status: 'WAIT_LOW_ZONE',
      range: { ...base.range!, low: 70, high: 90, widthPercent: 28, positionPercent: 80, zone: 'HIGH', stability: 'UNSTABLE', durationMs: 24 * 60 * 60_000, category: 'EXTREME' },
      gridProfit: { ...base.gridProfit, state: 'UNFAVORABLE', netCycleReturnPercent: -0.2 },
      timestamps: { ...base.timestamps, assessedAt: '2026-12-24T12:40:56.123Z' },
    },
    {
      ...base,
      symbol: 'ADA-USDC',
      price: 70,
      turnover24h: 35000,
      status: 'WAIT_RANGE',
      breakout: { ...base.breakout, downsideRisk: true },
      range: { ...base.range!, low: 60, high: 85, widthPercent: 12, positionPercent: 40, zone: 'MID', stability: 'DEVELOPING', durationMs: 18 * 60 * 60_000, category: 'WIDE' },
      timestamps: { ...base.timestamps, assessedAt: '2026-12-24T12:10:56.123Z' },
    },
  ],
  unresolvedSymbols: [],
  warnings: ['FIRST_WARNING', 'SECOND_WARNING'],
});

describe('spot grid scanner', () => {
  let api: { getSpotGridOpportunities: ReturnType<typeof vi.fn> };
  beforeEach(async () => {
    Object.defineProperty(globalThis, 'localStorage', {
      value: createMemoryStorage(),
      configurable: true,
      writable: true,
    });
    localStorage.clear();
    api = { getSpotGridOpportunities: vi.fn(() => of(createResult())) };
    await TestBed.configureTestingModule({ imports: [ScannerComponent], providers: [{ provide: ScannerService, useValue: api }] }).compileComponents();
  });

  it('uses sensible defaults and backend order when unsorted', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    expect(api.getSpotGridOpportunities).toHaveBeenCalledWith({ minTurnover: 25000, limit: 100, duration: '12h' });
    expect(c.filter).toBe('ALL');
    expect(c.selectedDuration).toBe('12h');
    expect(c.warningsExpanded).toBe(false);
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'SOL-USDC', 'XRP-USDC', 'ADA-USDC']);
    expect(fixture.nativeElement.textContent).toContain('2026-12-24 12:34:56.123');
    expect(fixture.nativeElement.textContent).not.toContain('FIRST_WARNING');
    fixture.destroy();
  });

  it('renders labeled result rows with functional sorting, filters, details and chart actions', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const root = fixture.nativeElement as HTMLElement;
    const rows = () => Array.from(root.querySelectorAll<HTMLTableRowElement>('.opportunity-row'));
    const labels = ['Symbol', 'Price', '24h turnover', 'Status', 'Range low / high', 'Width', 'Category', 'Position / zone', 'Stability', 'Duration', 'Net cycle', 'Assessed at (UTC)', 'Actions'];
    expect(rows()).toHaveLength(5);
    expect(Array.from(rows()[0].querySelectorAll('td'), (cell) => cell.dataset['label'])).toEqual(labels);
    expect(root.querySelectorAll('th .sort-button')).toHaveLength(12);

    const priceHeader = root.querySelectorAll<HTMLTableCellElement>('th')[1];
    priceHeader.querySelector('button')!.click();
    fixture.detectChanges();
    expect(priceHeader.getAttribute('aria-sort')).toBe('ascending');
    expect(rows()[0].textContent).toContain('SOL-USDC');
    priceHeader.querySelector('button')!.click();
    fixture.detectChanges();
    expect(priceHeader.getAttribute('aria-sort')).toBe('descending');
    expect(rows()[0].textContent).toContain('BTC-USDC');

    const actions = rows()[0].querySelectorAll<HTMLButtonElement>('.actions button');
    expect(actions[0].getAttribute('aria-expanded')).toBe('false');
    actions[0].click();
    fixture.detectChanges();
    expect(actions[0].getAttribute('aria-expanded')).toBe('true');
    expect(rows()[0].nextElementSibling?.textContent).toContain('TEST_REASON');
    expect(rows()[0].nextElementSibling?.textContent).toContain('Fees unavailable');
    actions[0].click();
    fixture.detectChanges();
    expect(root.querySelector('.details-row')).toBeNull();

    Array.from(root.querySelectorAll<HTMLButtonElement>('.spot-filters button')).find((button) => button.textContent?.trim() === 'DOWNSIDE')!.click();
    fixture.detectChanges();
    expect(rows()).toHaveLength(2);
    expect(rows()[0].textContent).toContain('ETH-USDC');
    rows()[0].querySelectorAll<HTMLButtonElement>('.actions button')[1].click();
    fixture.detectChanges();
    expect(fixture.componentInstance.selected?.symbol).toBe('ETH-USDC');
    fixture.destroy();
  });

  it('cycles ascending, descending, then clear sorting without mutating backend order', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.toggleSort('price');
    expect(c.direction).toBe('asc');
    expect(c.visible.map((x) => x.symbol)).toEqual(['SOL-USDC', 'ADA-USDC', 'XRP-USDC', 'ETH-USDC', 'BTC-USDC']);
    c.toggleSort('price');
    expect(c.direction).toBe('desc');
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'XRP-USDC', 'ADA-USDC', 'SOL-USDC']);
    c.toggleSort('price');
    expect(c.sort).toBeNull();
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'SOL-USDC', 'XRP-USDC', 'ADA-USDC']);
    fixture.destroy();
  });

  it('sorts numeric, percentage, date and text columns including nullable unknown values', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.toggleSort('symbol');
    expect(c.visible.map((x) => x.symbol)).toEqual(['ADA-USDC', 'BTC-USDC', 'ETH-USDC', 'SOL-USDC', 'XRP-USDC']);
    c.toggleSort('width');
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'ETH-USDC', 'ADA-USDC', 'XRP-USDC', 'SOL-USDC']);
    c.toggleSort('assessedAt');
    expect(c.visible.map((x) => x.symbol)).toEqual(['ADA-USDC', 'SOL-USDC', 'ETH-USDC', 'BTC-USDC', 'XRP-USDC']);
    c.toggleSort('profit');
    expect(c.visible[0].symbol).toBe('XRP-USDC');
    c.toggleSort('width');
    c.toggleSort('width');
    expect(c.visible.map((x) => x.symbol).at(-1)).toBe('SOL-USDC');
    fixture.destroy();
  });

  it('uses semantic status/stability ordering and keeps sorting working with filters', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    c.toggleSort('status');
    expect(c.visible.map((x) => x.symbol)).toEqual(['BTC-USDC', 'XRP-USDC', 'SOL-USDC', 'ADA-USDC', 'ETH-USDC']);
    c.toggleSort('stability');
    expect(c.visible.map((x) => x.symbol)).toEqual(['XRP-USDC', 'ETH-USDC', 'ADA-USDC', 'BTC-USDC', 'SOL-USDC']);
    c.setFilter('DOWNSIDE');
    c.toggleSort('price');
    expect(c.visible.map((x) => x.symbol)).toEqual(['ADA-USDC', 'ETH-USDC']);
    fixture.destroy();
  });

  it('supports collapsible warnings with count and clear empty state', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    const header = fixture.nativeElement.querySelector('.warnings-header') as HTMLButtonElement;
    expect(fixture.nativeElement.textContent).toContain('Scan warnings (2)');
    expect(fixture.nativeElement.textContent).not.toContain('FIRST_WARNING');
    header.click();
    fixture.detectChanges();
    expect(c.warningsExpanded).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('FIRST_WARNING');
    header.click();
    fixture.detectChanges();
    expect(c.warningsExpanded).toBe(false);
    expect(fixture.nativeElement.textContent).not.toContain('FIRST_WARNING');
    c.warnings = [];
    header.click();
    fixture.detectChanges();
    expect(fixture.nativeElement.textContent).toContain('No warnings for this scan.');
    fixture.destroy();
  });

  it('restores persisted settings and survives malformed storage safely', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1,
      filter: 'READY',
      minTurnover: 12345,
      limit: 42,
      selectedDuration: '12h',
      sort: 'turnover24h',
      direction: 'desc',
      warningsExpanded: true,
    }));
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    expect(api.getSpotGridOpportunities).toHaveBeenCalledWith({ minTurnover: 12345, limit: 42, duration: '12h' });
    expect(c.filter).toBe('READY');
    expect(c.selectedDuration).toBe('12h');
    expect(c.warningsExpanded).toBe(true);
    expect(c.sort).toBe('turnover24h');
    expect(c.direction).toBe('desc');
    const stored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stored.filter).toBe('READY');
    fixture.destroy();

    localStorage.setItem(STORAGE_KEY, '{bad-json');
    const malformedFixture = TestBed.createComponent(ScannerComponent);
    malformedFixture.detectChanges();
    const malformed = malformedFixture.componentInstance;
    expect(malformed.filter).toBe('ALL');
    expect(malformed.selectedDuration).toBe('12h');
    expect(malformed.warningsExpanded).toBe(false);
    malformedFixture.destroy();
  });

  it('persists duration and form settings without accidental initialization overwrite', () => {
    localStorage.setItem(STORAGE_KEY, JSON.stringify({
      version: 1,
      filter: 'ALL',
      minTurnover: 777,
      limit: 33,
      selectedDuration: '24h',
      sort: null,
      direction: 'asc',
      warningsExpanded: false,
    }));
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();
    const c = fixture.componentInstance;
    expect(api.getSpotGridOpportunities).toHaveBeenCalledWith({ minTurnover: 777, limit: 33, duration: '24h' });
    const stillStored = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(stillStored.minTurnover).toBe(777);
    c.setSelectedDuration('12h');
    c.form.patchValue({ minTurnover: 456, limit: 44 });
    fixture.detectChanges();
    const updated = JSON.parse(localStorage.getItem(STORAGE_KEY) ?? '{}');
    expect(updated.selectedDuration).toBe('12h');
    expect(updated.minTurnover).toBe(456);
    expect(updated.limit).toBe(44);
    fixture.destroy();

    const second = TestBed.createComponent(ScannerComponent);
    second.detectChanges();
    expect(second.componentInstance.selectedDuration).toBe('12h');
    second.destroy();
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
    first.next(createResult());
    expect(c.state).toBe('loading');
    second.next({
      ...createResult(),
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

  it('switching duration auto-runs a fresh scan with duration query and ignores stale older responses', () => {
    const first = new Subject<SpotGridResult>();
    const second = new Subject<SpotGridResult>();
    api.getSpotGridOpportunities.mockReset();
    api.getSpotGridOpportunities.mockReturnValueOnce(first).mockReturnValueOnce(second);

    const fixture = TestBed.createComponent(ScannerComponent);
    const c = fixture.componentInstance;
    fixture.detectChanges();
    expect(api.getSpotGridOpportunities).toHaveBeenNthCalledWith(1, { minTurnover: 25000, limit: 100, duration: '12h' });
    expect(c.state).toBe('loading');

    c.setSelectedDuration('24h');
    expect(api.getSpotGridOpportunities).toHaveBeenNthCalledWith(2, { minTurnover: 25000, limit: 100, duration: '24h' });
    expect(c.state).toBe('loading');

    first.next({ ...createResult(), duration: '12h', opportunities: [{ ...createResult().opportunities[0]!, symbol: 'OLD-USDC' }] });
    expect(c.opportunities.map((x) => x.symbol)).not.toContain('OLD-USDC');

    second.next({ ...createResult(), duration: '24h', opportunities: [{ ...createResult().opportunities[0]!, symbol: 'NEW-USDC' }] });
    fixture.detectChanges();
    expect(c.opportunities.map((x) => x.symbol)).toEqual(['NEW-USDC']);
    expect(c.selectedDuration).toBe('24h');
    fixture.destroy();
  });

  it('calls spot-grid endpoint even when persisted market is UM_XPERP', () => {
    localStorage.setItem('tbot.marketType', 'UM_XPERP');
    const fixture = TestBed.createComponent(ScannerComponent);
    fixture.detectChanges();

    expect(api.getSpotGridOpportunities).toHaveBeenCalledWith({ minTurnover: 25000, limit: 100, duration: '12h' });
    expect(fixture.componentInstance.state).toBe('success');
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Spot grid opportunities');
    expect(text).not.toContain('Scanner unavailable for USD UM X-Perps');
    fixture.destroy();
  });

  it('is unaffected when Market Signals market selection changes at runtime', () => {
    const fixture = TestBed.createComponent(ScannerComponent);
    const market = TestBed.inject(MarketSelectionService);
    fixture.detectChanges();

    expect(api.getSpotGridOpportunities).toHaveBeenCalledTimes(1);
    const initialOpportunities = fixture.componentInstance.opportunities;
    const initialGeneratedAt = fixture.componentInstance.generatedAt;
    const initialState = fixture.componentInstance.state;

    market.setMarketType('UM_XPERP');
    market.setMarketType('SPOT');

    expect(api.getSpotGridOpportunities).toHaveBeenCalledTimes(1);
    expect(fixture.componentInstance.state).toBe(initialState);
    expect(fixture.componentInstance.opportunities).toBe(initialOpportunities);
    expect(fixture.componentInstance.generatedAt).toBe(initialGeneratedAt);
    fixture.destroy();
  });
});
