import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { DashboardComponent } from './dashboard.component';
import { MarketSelectionService } from '../market-selection.service';

describe('DashboardComponent', () => {
  beforeEach(() => {
    localStorage.setItem('tbot.marketType', 'SPOT');
    localStorage.removeItem('okx-dashboard-activity-open');
    localStorage.removeItem('okx-dashboard-alerts-open');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('okx-dashboard-activity-open');
    localStorage.removeItem('okx-dashboard-alerts-open');
  });

  it('renders asynchronous scanner responses without a user event', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.autoDetectChanges();

    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT').flush({ data: [] });
    http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'SPOT').flush({ data: {
      counters: { wsStatus: 'CONNECTED', receivedTrades: 42, activeInstruments: 3, pumpAlerts: 0, dumpAlerts: 0 },
      events: [{ timestamp: 1700000000000, type: 'SYSTEM', message: 'WebSocket connected' }],
      detection: { windowSeconds: 5, minPriceChangePercent: 0.7, minVolumeRatio: 2, minTurnover: 750, minTradeCount: 6, baselineSamples: 20, cooldownMs: 60000 },
    } });
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Backend status: OK');
    expect(text).toContain('CONNECTED');
    expect(text).toContain('42');
    expect(text).toContain('WebSocket connected');
    expect(text).toContain('scanner receiving trades');
    expect(text).toContain('PUMP: ≥ +0.7%');
    expect(text).toContain('DUMP: ≤ −0.7%');
    expect(text).toContain('Turnover ratio: ≥ 2×');
    expect(text).toContain('750 USDC');
    expect(text).toContain('median of 20 completed windows');
    const panels = fixture.nativeElement.querySelectorAll('details.dashboard-panel') as NodeListOf<HTMLDetailsElement>;
    expect(panels.length).toBe(2);
    expect(panels[0].open).toBe(true);
    expect(panels[1].open).toBe(true);
    expect(panels[0].querySelector('.activity-panel')).toBeTruthy();
    expect(panels[1].querySelector('.alerts-panel')).toBeTruthy();
    panels[0].open = false;
    expect(panels[1].open).toBe(true);
    fixture.destroy();
    http.verify();
  });

  it('does not claim the scanner is running when disconnected', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.autoDetectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT').flush({ data: [] });
    http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'SPOT').flush({ data: {
      counters: { wsStatus: 'DISCONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 },
      events: [],
    } });
    await fixture.whenStable();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Scanner connection or trade feed not confirmed');
    expect(text).not.toContain('scanner receiving trades');
    expect(text).toContain('Detection criteria unavailable');
    fixture.destroy();
    http.verify();
  });

  it('restores each panel independently after recreation', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const http = TestBed.inject(HttpTestingController);
    const first = TestBed.createComponent(DashboardComponent);
    first.detectChanges();
    const panels = first.nativeElement.querySelectorAll('details.dashboard-panel') as NodeListOf<HTMLDetailsElement>;
    panels[0].open = false;
    panels[0].dispatchEvent(new Event('toggle'));
    expect(localStorage.getItem('okx-dashboard-activity-open')).toBe('false');
    expect(panels[1].open).toBe(true);
    first.destroy();
    http.match(() => true).filter((request) => !request.cancelled).forEach((request) => request.flush({}));

    const restored = TestBed.createComponent(DashboardComponent);
    restored.detectChanges();
    const restoredPanels = restored.nativeElement.querySelectorAll('details.dashboard-panel') as NodeListOf<HTMLDetailsElement>;
    expect(restoredPanels[0].open).toBe(false);
    expect(restoredPanels[1].open).toBe(true);
    restoredPanels[1].open = false;
    restoredPanels[1].dispatchEvent(new Event('toggle'));
    restoredPanels[0].open = true;
    restoredPanels[0].dispatchEvent(new Event('toggle'));
    expect(localStorage.getItem('okx-dashboard-activity-open')).toBe('true');
    expect(localStorage.getItem('okx-dashboard-alerts-open')).toBe('false');
    restored.destroy();
    http.match(() => true).filter((request) => !request.cancelled).forEach((request) => request.flush({}));
    http.verify();
  });

  it('defaults to open and remains usable if storage is blocked', async () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    fixture.detectChanges();
    const panels = fixture.nativeElement.querySelectorAll('details.dashboard-panel') as NodeListOf<HTMLDetailsElement>;
    expect(panels[0].open).toBe(true);
    panels[0].open = false;
    expect(() => panels[0].dispatchEvent(new Event('toggle'))).not.toThrow();
    expect(fixture.componentInstance.activityPanelOpen).toBe(false);
    fixture.destroy();
    const http = TestBed.inject(HttpTestingController);
    http.match(() => true).filter((request) => !request.cancelled).forEach((request) => request.flush({}));
    http.verify();
  });

  it('switches signal and activity polling markets and ignores cancelled stale responses', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    const market = TestBed.inject(MarketSelectionService);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    const oldSignals = http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT');
    const oldActivity = http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'SPOT');

    market.setMarketType('UM_XPERP');
    expect(oldSignals.cancelled).toBe(true);
    expect(oldActivity.cancelled).toBe(true);
    http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'UM_XPERP').flush({ data: [
      { type: 'PUMP', instrument: 'BTC-USDC', timestamp: 1, turnover: 10, volumeRatio: 2, priceChangePercent: 1, windowSeconds: 5, marketType: 'SPOT' },
      { type: 'DUMP', instrument: 'BTC-USD_UM_XPERP', timestamp: 2, turnover: 20, volumeRatio: 3, priceChangePercent: -1, windowSeconds: 5, marketType: 'UM_XPERP' },
    ] });
    http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'UM_XPERP').flush({ data: {
      counters: { wsStatus: 'CONNECTED', receivedTrades: 1, activeInstruments: 1, pumpAlerts: 0, dumpAlerts: 1 }, events: [],
    } });
    await fixture.whenStable();
    expect(fixture.componentInstance.signals.map((signal) => signal.instrument)).toEqual(['BTC-USD_UM_XPERP']);
    expect((fixture.nativeElement as HTMLElement).textContent).not.toContain('BTC-USDC');
    fixture.destroy();
    http.verify();
  });

  it('renders scalping fields, signed delta, unavailable values and estimated turnover', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });
    const pumpRequest = http.expectOne((req) => req.url === '/api/okx/signals');
    http.expectNone((req) => req.url === '/api/okx/scalping-signals');
    const selector = fixture.nativeElement.querySelector('select[aria-label="Signal mode"]') as HTMLSelectElement;
    expect(selector.value).toBe('PUMP_DUMP');
    selector.value = 'SCALPING';
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(pumpRequest.cancelled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('Loading scalping signals');
    http.expectOne((req) => req.url === '/api/okx/scalping-signals' && req.params.get('marketType') === 'SPOT').flush({ data: [
      { instrument: 'BTC-USDC', marketType: 'SPOT', direction: 'BUY', score: 87, level: 'CONFIRMED', priceChangePercent: -0.75, relativeVolume: 2.5, delta: -0.35, cvdDirection: 'DOWN', spreadPercent: 0.02, coveragePercent: 93, timestamp: 1700000000000, turnoverEstimated: true },
      { instrument: 'ETH-USDC', marketType: 'SPOT', direction: 'LONG', score: 0, level: 'WATCH', priceChangePercent: 0, relativeVolume: 0, delta: 0, cvdDirection: null, spreadPercent: null, coveragePercent: 0, timestamp: null, turnoverEstimated: false },
      { instrument: 'OTHER', marketType: 'UM_XPERP', direction: 'SHORT' },
      { instrument: 'SOL-USDC', direction: 'SHORT', level: 'SETUP' },
    ] });
    fixture.detectChanges();
    const rows = fixture.nativeElement.querySelectorAll('.alerts-panel tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(rows.length).toBe(2);
    expect(Array.from(rows[0].cells, (cell) => cell.textContent?.trim())).toEqual([
      '2023-11-14T22:13:20.000Z', 'BTC-USDC', 'SPOT', 'BUY', '87', 'CONFIRMED', '-0.75', '2.5', '-0.35', 'DOWN', '0.02', '93', 'Estimated',
    ]);
    expect(Array.from(rows[1].cells, (cell) => cell.textContent?.trim())).toEqual([
      'NA', 'ETH-USDC', 'SPOT', 'LONG', '0', 'WATCH', '0', '0', '0', 'NA', 'NA', '0', 'Not estimated',
    ]);
    expect(fixture.nativeElement.textContent).toContain('turnover used for these signals is an estimate');
    expect(fixture.nativeElement.textContent).not.toContain('OTHER');
    expect(fixture.nativeElement.textContent).not.toContain('SOL-USDC');
    fixture.destroy();
    http.verify();
  });

  it('cancels scalping requests on market and mode changes and clears stale data', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    const market = TestBed.inject(MarketSelectionService);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
    const activity = http.expectOne((req) => req.url === '/api/okx/activity');
    fixture.componentInstance.setSignalMode('SCALPING');
    const spot = http.expectOne((req) => req.url === '/api/okx/scalping-signals' && req.params.get('marketType') === 'SPOT');
    market.setMarketType('UM_XPERP');
    expect(spot.cancelled).toBe(true);
    expect(activity.cancelled).toBe(true);
    http.expectOne((req) => req.url === '/api/okx/activity' && req.params.get('marketType') === 'UM_XPERP').flush({ data: { events: [] } });
    http.expectOne((req) => req.url === '/api/okx/scalping-signals' && req.params.get('marketType') === 'UM_XPERP').flush({ data: [
      { instrument: 'XPERP', marketType: 'UM_XPERP', direction: 'SHORT' },
      { instrument: 'STALE', marketType: 'SPOT', direction: 'BUY' },
    ] });
    expect(fixture.componentInstance.scalpingSignals.map((signal) => signal.instrument)).toEqual(['XPERP']);
    fixture.componentInstance.setSignalMode('PUMP_DUMP');
    expect(fixture.componentInstance.scalpingSignals).toEqual([]);
    const pump = http.expectOne((req) => req.url === '/api/okx/signals' && req.params.get('marketType') === 'UM_XPERP');
    fixture.componentInstance.setSignalMode('SCALPING');
    expect(pump.cancelled).toBe(true);
    const pending = http.expectOne((req) => req.url === '/api/okx/scalping-signals' && req.params.get('marketType') === 'UM_XPERP');
    fixture.destroy();
    expect(pending.cancelled).toBe(true);
    http.verify();
  });

  it('retries scalping errors on the polling interval and cancels an overdue request', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    vi.useFakeTimers();
    try {
      const fixture = TestBed.createComponent(DashboardComponent);
      const http = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
      http.expectOne('/api/health').flush({ status: 'ok' });
      http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
      http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });
      fixture.componentInstance.setSignalMode('SCALPING');
      http.expectOne((req) => req.url === '/api/okx/scalping-signals').flush('error', { status: 500, statusText: 'Error' });
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('Failed to load OKX scalping signals. Retrying');
      vi.advanceTimersByTime(2000);
      const overdue = http.expectOne((req) => req.url === '/api/okx/scalping-signals');
      http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });
      vi.advanceTimersByTime(2000);
      expect(overdue.cancelled).toBe(true);
      http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });
      http.expectOne((req) => req.url === '/api/okx/scalping-signals').flush({ data: [] });
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('No scalping signals available.');
      expect(fixture.nativeElement.textContent).not.toContain('Failed to load OKX scalping signals');
      expect(fixture.nativeElement.textContent).not.toContain('Estimated turnover:');
      fixture.destroy();
      http.verify();
    } finally {
      vi.useRealTimers();
    }
  });
});
