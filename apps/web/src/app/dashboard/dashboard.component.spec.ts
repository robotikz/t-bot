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
});
