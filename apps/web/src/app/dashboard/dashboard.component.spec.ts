import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { afterEach, beforeEach, vi } from 'vitest';
import { DashboardComponent } from './dashboard.component';
import { MarketSelectionService } from '../market-selection.service';

const autoScanBatch = (marketType: 'SPOT' | 'UM_XPERP') => ({
  scanTimestamp: '2026-12-30T00:00:00.000Z',
  marketType,
  scannedInstruments: 0,
  totalInstruments: 0,
  universeVersion: 'auto-start',
  offset: 0,
  nextOffset: null,
  batchComplete: true,
  signals: [],
  skippedInstruments: [],
  errors: [],
});

function completeInitialAutomaticScan(http: HttpTestingController): void {
  http.expectOne((request) => request.url === '/api/manualOkxScan' && request.body.marketType === 'SPOT' && request.body.offset === 0).flush(autoScanBatch('SPOT'));
  http.expectOne((request) => request.url === '/api/manualOkxScan' && request.body.marketType === 'UM_XPERP' && request.body.offset === 0).flush(autoScanBatch('UM_XPERP'));
}

function expectCellLabelsToMatchHeaders(table: HTMLTableElement): void {
  const headers = Array.from(table.querySelectorAll('thead th'), (header) => header.textContent?.trim());
  const rows = table.querySelectorAll<HTMLTableRowElement>('tbody tr');
  expect(rows.length).toBeGreaterThan(0);
  for (const row of rows) {
    expect(Array.from(row.cells, (cell) => cell.getAttribute('data-label'))).toEqual(headers);
  }
}

describe('DashboardComponent', () => {
  beforeEach(() => {
    localStorage.setItem('tbot.marketType', 'SPOT');
    localStorage.removeItem('okx-dashboard-manual-scanner-open');
    localStorage.removeItem('okx-dashboard-activity-open');
    localStorage.removeItem('okx-dashboard-alerts-open');
    localStorage.removeItem('okx-dashboard-auto-scan-interval');
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('okx-dashboard-manual-scanner-open');
    localStorage.removeItem('okx-dashboard-activity-open');
    localStorage.removeItem('okx-dashboard-alerts-open');
    localStorage.removeItem('okx-dashboard-auto-scan-interval');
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
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    await fixture.whenStable();

    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(fixture.nativeElement.querySelector('h1')?.textContent?.trim()).toBe('Market Signals');
    expect((fixture.nativeElement.querySelector('.scan-button') as HTMLButtonElement).textContent?.trim()).toBe('Scan Market');
    const marketSelector = fixture.nativeElement.querySelector('select[aria-label="Signals market"]') as HTMLSelectElement;
    expect(marketSelector).toBeTruthy();
    expect(Array.from(marketSelector.options, (option) => ({ value: option.value, text: option.textContent?.trim() }))).toEqual([
      { value: 'SPOT', text: 'USDC Spot' },
      { value: 'UM_XPERP', text: 'USD UM X-Perps' },
    ]);
    expect(Array.from(fixture.nativeElement.querySelectorAll('select[aria-label="Automatic scan interval"] option') as NodeListOf<HTMLOptionElement>, (option) => option.value)).toEqual(['30', '60']);
    const intervalSelector = fixture.nativeElement.querySelector('select[aria-label="Automatic scan interval"]') as HTMLSelectElement;
    expect(intervalSelector.value).toBe('30');
    expect(text).toContain('OKX Momentum Signals');
    const modeOptions = Array.from(fixture.nativeElement.querySelectorAll('select[aria-label="Signal mode"] option') as NodeListOf<HTMLOptionElement>);
    expect(modeOptions.map((option) => option.textContent?.trim())).toEqual(['Momentum Signals', 'Scalping Signals', 'Combined Signals']);
    expect(modeOptions.map((option) => option.value)).toEqual(['PUMP_DUMP', 'SCALPING', 'COMBINED']);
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
    const panels = fixture.nativeElement.querySelectorAll('details.dashboard-panel:not(.manual-scanner-panel)') as NodeListOf<HTMLDetailsElement>;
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

  it('switches market from the Market Signals selector and persists the selection', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    const oldSignals = http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT');
    const oldActivity = http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'SPOT');
    const selector = fixture.nativeElement.querySelector('select[aria-label="Signals market"]') as HTMLSelectElement;
    expect(selector.value).toBe('SPOT');
    selector.value = 'UM_XPERP';
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(oldSignals.cancelled).toBe(true);
    expect(oldActivity.cancelled).toBe(true);
    expect(localStorage.getItem('tbot.marketType')).toBe('UM_XPERP');
    http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'UM_XPERP').flush({ data: [] });
    http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'UM_XPERP').flush({ data: {
      counters: { wsStatus: 'CONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 },
      events: [],
    } });
    fixture.destroy();
    http.verify();
  });

  it('does not claim the scanner is running when disconnected and starts fallback market scanning', async () => {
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
    http.expectOne((request) => request.url === '/api/manualOkxScan' && request.body.marketType === 'SPOT' && request.body.offset === 0 && request.body.limit === 25).flush({
      scanTimestamp: '2026-12-30T00:00:00.000Z',
      marketType: 'SPOT',
      scannedInstruments: 0,
      totalInstruments: 0,
      universeVersion: 'fallback',
      offset: 0,
      nextOffset: null,
      batchComplete: true,
      signals: [],
      skippedInstruments: [],
      errors: [],
    });
    http.expectOne((request) => request.url === '/api/manualOkxScan' && request.body.marketType === 'UM_XPERP' && request.body.offset === 0 && request.body.limit === 25).flush({
      scanTimestamp: '2026-12-30T00:00:00.000Z',
      marketType: 'UM_XPERP',
      scannedInstruments: 0,
      totalInstruments: 0,
      universeVersion: 'fallback',
      offset: 0,
      nextOffset: null,
      batchComplete: true,
      signals: [],
      skippedInstruments: [],
      errors: [],
    });
    await fixture.whenStable();
    const text = (fixture.nativeElement as HTMLElement).textContent ?? '';
    expect(text).toContain('Scanner connection or trade feed not confirmed');
    expect(text).not.toContain('scanner receiving trades');
    expect(text).toContain('Detection criteria unavailable');
    expect(fixture.componentInstance.autoScanRunning).toBe(true);
    fixture.destroy();
    http.verify();
  });

  it('keeps scan progress, labeled activity and signal tables accessible', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [
      { type: 'PUMP', instrument: 'BTC-USDC', timestamp: 1700000000000, turnover: 1000, volumeRatio: 2, priceChangePercent: 1, windowSeconds: 5, marketType: 'SPOT' },
    ] });
    http.expectOne((request) => request.url === '/api/okx/activity').flush({ data: {
      counters: { wsStatus: 'CONNECTED', receivedTrades: 1, activeInstruments: 1, pumpAlerts: 1, dumpAlerts: 0 },
      events: [{ timestamp: 1700000000000, type: 'SIGNAL', instrument: 'BTC-USDC', message: 'Momentum detected', source: 'Live Scanner', marketType: 'SPOT' }],
    } });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    fixture.componentInstance.manualScanLoading = true;
    fixture.componentInstance.manualScanScanned = 5;
    fixture.componentInstance.manualScanTotal = 10;
    fixture.componentInstance.manualScanTotalDiscovered = true;
    fixture.componentInstance.manualScanResult = {
      scanTimestamp: '2026-12-19T12:00:00Z',
      instrumentsDiscovered: { spotUsdc: 10, usdUmXperp: 0 },
      instrumentsChecked: 5,
      signals: [{ instrument: 'ETH-USDC', marketType: 'SPOT', direction: 'DUMP', priceChangePercent: -1, volumeRatio: 2, turnover: 1000, turnoverCurrency: 'USDC', timestamp: '2026-12-19T12:00:00Z' }],
      skippedInstruments: [], errors: [],
    };
    fixture.detectChanges();

    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.manual-scan-controls [role="status"]')?.textContent).toContain('5 / 10 instruments · 50%');
    expect(root.querySelector('.activity-row')?.textContent).toContain('Momentum detected');
    const activity = root.querySelector('.activity-row') as HTMLElement;
    expect(Array.from(activity.children, (field) => field.getAttribute('data-label'))).toEqual(['Timestamp', 'Type', 'Instrument', 'Message']);
    expect(activity.textContent).toContain('Live Scanner');
    expect(activity.textContent).toContain('SPOT');
    expect(root.querySelectorAll('.activity-log').length).toBe(1);
    expect(root.querySelectorAll('h2').length).toBe(3);
    const regions = root.querySelectorAll<HTMLElement>('.table-wrap[role="region"]');
    expect(regions.length).toBe(2);
    expect(Array.from(regions, (region) => region.getAttribute('aria-label'))).toEqual([
      'Manual scan signals table',
      'Momentum signals table',
    ]);
    for (const region of regions) {
      expect(region.tabIndex).toBe(0);
      expectCellLabelsToMatchHeaders(region.querySelector('table') as HTMLTableElement);
    }
    expect(Array.from(regions[0].querySelectorAll('tbody td'), (cell) => cell.textContent?.trim())).toEqual([
      'ETH-USDC', 'SPOT', 'DUMP', '-1', '2×', '1,000 USDC', '2026-12-19T12:00:00Z',
    ]);
    const styles = Array.from(document.querySelectorAll('style'), (style) => style.textContent ?? '')
      .find((style) => style.includes('.activity-row') && style.includes('@media (max-width: 720px)'));
    expect(styles).toBeTruthy();
    const [desktopStyles, mobileStyles] = styles!.split('@media (max-width: 720px)');
    expect(desktopStyles).toContain('grid-template-columns: 220px 140px 140px 1fr');
    expect(desktopStyles).toContain('border-collapse: collapse');
    expect(mobileStyles).toContain('content: attr(data-label)');
    expect(mobileStyles).toMatch(/tbody\[[^\]]+\]\s+tr\[[^\]]+\]/);
    expect(mobileStyles).toContain('grid-template-columns: minmax(0, 2fr) minmax(0, 3fr)');
    expect(mobileStyles).toContain('height: 18rem');
    fixture.destroy();
    http.verify();
  });

  it('keeps auto-scroll on the activity log when updates are paused and resumed', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    vi.useFakeTimers();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    try {
      fixture.detectChanges();
      const log = fixture.nativeElement.querySelector('.activity-log') as HTMLElement;
      Object.defineProperty(log, 'scrollHeight', { configurable: true, value: 500 });
      http.expectOne('/api/health').flush({ status: 'ok' });
      completeInitialAutomaticScan(http);
      fixture.componentInstance.stopAutomaticScan();
      http.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [] });
      http.expectOne((request) => request.url === '/api/okx/activity').flush({ data: { events: [{ timestamp: 1, type: 'SYSTEM', message: 'First' }] } });
      vi.advanceTimersByTime(0);
      expect(log.scrollTop).toBe(500);

      const button = fixture.nativeElement.querySelector('.activity-controls button') as HTMLButtonElement;
      button.click();
      log.scrollTop = 42;
      vi.advanceTimersByTime(2000);
      http.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [] });
      http.expectOne((request) => request.url === '/api/okx/activity').flush({ data: { events: [{ timestamp: 2, type: 'SYSTEM', message: 'Paused' }] } });
      vi.advanceTimersByTime(0);
      fixture.detectChanges();
      expect(log.scrollTop).toBe(42);
      expect(log.textContent).toContain('Paused');
      expect(button.textContent).toContain('Resume Auto-Scroll');

      button.click();
      vi.advanceTimersByTime(2000);
      http.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [] });
      http.expectOne((request) => request.url === '/api/okx/activity').flush({ data: { events: [{ timestamp: 3, type: 'SYSTEM', message: 'Resumed' }] } });
      vi.advanceTimersByTime(0);
      fixture.detectChanges();
      expect(log.scrollTop).toBe(500);
      expect(log.textContent).toContain('Resumed');
      http.verify();
    } finally {
      fixture.destroy();
      vi.useRealTimers();
    }
  });

  it('renders momentum signal statuses and reloads by selected status filter', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    const activeSignals = http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT' && request.params.get('status') === null);
    activeSignals.flush({ data: [
      { type: 'PUMP', status: 'WATCH', instrument: 'BTC-USDC', timestamp: 1700000000000, expiresAt: 1700000060000, turnover: 1000, volumeRatio: 2, priceChangePercent: 1, windowSeconds: 5, marketType: 'SPOT' },
      { type: 'DUMP', status: 'CONFIRMED', instrument: 'ETH-USDC', timestamp: 1700000001000, expiresAt: 1700000061000, turnover: 1200, volumeRatio: 2.2, priceChangePercent: -1.1, windowSeconds: 5, marketType: 'SPOT' },
    ] });
    http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'SPOT').flush({ data: {
      counters: { wsStatus: 'CONNECTED', receivedTrades: 1, activeInstruments: 1, pumpAlerts: 1, dumpAlerts: 1 },
      events: [],
    } });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    fixture.detectChanges();

    const headers = Array.from(fixture.nativeElement.querySelectorAll('.alerts-panel thead th') as NodeListOf<HTMLTableCellElement>, (th) => th.textContent?.trim());
    expect(headers).toContain('Status');
    const statuses = Array.from(fixture.nativeElement.querySelectorAll('.alerts-panel tbody tr td:nth-child(5) .signal-status') as NodeListOf<HTMLElement>);
    expect(statuses.map((cell) => cell.textContent?.trim())).toEqual(['CONFIRMED', 'WATCH']);
    expect(statuses[0].className).toContain('signal-status-confirmed');
    expect(statuses[1].className).toContain('signal-status-watch');

    const filter = fixture.nativeElement.querySelector('select[aria-label="Momentum signal status"]') as HTMLSelectElement;
    filter.value = 'EXPIRED';
    filter.dispatchEvent(new Event('change'));
    fixture.detectChanges();

    http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'SPOT' && request.params.get('status') === 'EXPIRED').flush({ data: [
      { type: 'PUMP', status: 'EXPIRED', instrument: 'SOL-USDC', timestamp: 1700000002000, expiresAt: 1700000003000, turnover: 800, volumeRatio: 1.8, priceChangePercent: 0.7, windowSeconds: 5, marketType: 'SPOT' },
    ] });
    fixture.detectChanges();
    const expiredStatus = fixture.nativeElement.querySelector('.alerts-panel tbody tr td:nth-child(5) .signal-status') as HTMLElement;
    expect(expiredStatus.textContent?.trim()).toBe('EXPIRED');
    expect(expiredStatus.className).toContain('signal-status-expired');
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
    const manualPanel = first.nativeElement.querySelector('details.manual-scanner-panel') as HTMLDetailsElement;
    const panels = first.nativeElement.querySelectorAll('details.dashboard-panel:not(.manual-scanner-panel)') as NodeListOf<HTMLDetailsElement>;
    manualPanel.open = false;
    manualPanel.dispatchEvent(new Event('toggle'));
    expect(localStorage.getItem('okx-dashboard-manual-scanner-open')).toBe('false');
    panels[0].open = false;
    panels[0].dispatchEvent(new Event('toggle'));
    expect(localStorage.getItem('okx-dashboard-activity-open')).toBe('false');
    expect(panels[1].open).toBe(true);
    first.destroy();
    http.match(() => true).filter((request) => !request.cancelled).forEach((request) => request.flush({}));

    const restored = TestBed.createComponent(DashboardComponent);
    restored.detectChanges();
    const restoredManualPanel = restored.nativeElement.querySelector('details.manual-scanner-panel') as HTMLDetailsElement;
    const restoredPanels = restored.nativeElement.querySelectorAll('details.dashboard-panel:not(.manual-scanner-panel)') as NodeListOf<HTMLDetailsElement>;
    expect(restoredManualPanel.open).toBe(false);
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
    const manualPanel = fixture.nativeElement.querySelector('details.manual-scanner-panel') as HTMLDetailsElement;
    const panels = fixture.nativeElement.querySelectorAll('details.dashboard-panel:not(.manual-scanner-panel)') as NodeListOf<HTMLDetailsElement>;
    expect(manualPanel.open).toBe(true);
    expect(panels[0].open).toBe(true);
    panels[0].open = false;
    expect(() => panels[0].dispatchEvent(new Event('toggle'))).not.toThrow();
    expect(fixture.componentInstance.activityPanelOpen).toBe(false);
    fixture.destroy();
    const http = TestBed.inject(HttpTestingController);
    http.match(() => true).filter((request) => !request.cancelled).forEach((request) => request.flush({}));
    http.verify();
  });

  it('persists automatic scan interval in local storage and restores it', async () => {
    localStorage.setItem('okx-dashboard-auto-scan-interval', '60');
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [] });
    http.expectOne((request) => request.url === '/api/okx/activity').flush({ data: { events: [], counters: { wsStatus: 'CONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 } } });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    expect(fixture.componentInstance.autoScanIntervalSeconds).toBe(60);
    fixture.componentInstance.setAutoScanInterval(30);
    expect(localStorage.getItem('okx-dashboard-auto-scan-interval')).toBe('30');

    fixture.destroy();
    http.verify();

    const restored = TestBed.createComponent(DashboardComponent);
    const restoredHttp = TestBed.inject(HttpTestingController);
    restored.detectChanges();
    restoredHttp.expectOne('/api/health').flush({ status: 'ok' });
    restoredHttp.expectOne((request) => request.url === '/api/okx/signals').flush({ data: [] });
    restoredHttp.expectOne((request) => request.url === '/api/okx/activity').flush({ data: { events: [], counters: { wsStatus: 'CONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 } } });
    completeInitialAutomaticScan(restoredHttp);
    restored.componentInstance.stopAutomaticScan();
    expect(restored.componentInstance.autoScanIntervalSeconds).toBe(30);
    const selector = restored.nativeElement.querySelector('select[aria-label="Automatic scan interval"]') as HTMLSelectElement;
    expect(selector.value).toBe('30');
    restored.destroy();
    restoredHttp.verify();
  });

  it('resets invalid or empty saved automatic scan interval to 30 seconds', async () => {
    localStorage.setItem('okx-dashboard-auto-scan-interval', '');
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();

    const fixture = TestBed.createComponent(DashboardComponent);
    expect(fixture.componentInstance.autoScanIntervalSeconds).toBe(30);
    expect(localStorage.getItem('okx-dashboard-auto-scan-interval')).toBe('30');
    fixture.destroy();

    localStorage.setItem('okx-dashboard-auto-scan-interval', '15');
    const invalidFixture = TestBed.createComponent(DashboardComponent);
    expect(invalidFixture.componentInstance.autoScanIntervalSeconds).toBe(30);
    expect(localStorage.getItem('okx-dashboard-auto-scan-interval')).toBe('30');
    invalidFixture.destroy();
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
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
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
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    const pumpRequest = http.expectOne((req) => req.url === '/api/okx/signals');
    http.expectNone((req) => req.url === '/api/okx/scalping-signals');
    const selector = fixture.nativeElement.querySelector('select[aria-label="Signal mode"]') as HTMLSelectElement;
    expect(selector.value).toBe('PUMP_DUMP');
    selector.value = 'SCALPING';
    selector.dispatchEvent(new Event('change'));
    fixture.detectChanges();
    expect(pumpRequest.cancelled).toBe(true);
    expect(fixture.nativeElement.textContent).toContain('OKX Scalping Signals');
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
    expectCellLabelsToMatchHeaders(fixture.nativeElement.querySelector('.alerts-panel table') as HTMLTableElement);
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

  describe('manual OKX batches', () => {
    let fixture: ReturnType<typeof TestBed.createComponent<DashboardComponent>>;
    let http: HttpTestingController;
    const timestamp = '2026-12-19T12:00:00.000Z';
    type ManualMarket = 'SPOT' | 'UM_XPERP';
    const batch = (marketType: ManualMarket, offset: number, scannedInstruments: number, totalInstruments: number, extra: object = {}) => ({
      scanTimestamp: timestamp, marketType, offset, scannedInstruments, totalInstruments, universeVersion: 'version-1',
      nextOffset: offset + scannedInstruments < totalInstruments ? offset + scannedInstruments : null,
      batchComplete: true, signals: [], skippedInstruments: [], errors: [], ...extra,
    });
    const signal = (instrument: string, marketType: ManualMarket, priceChangePercent: number) => ({
      instrument, marketType, direction: priceChangePercent < 0 ? 'DUMP' : 'PUMP', priceChangePercent,
      volumeRatio: 2, turnover: 1200, turnoverCurrency: marketType === 'SPOT' ? 'USDC' : 'USD', timestamp,
    });
    const request = (marketType: ManualMarket, offset: number, limit = 25) => {
      const pending = http.expectOne('/api/manualOkxScan');
      expect(pending.request.method).toBe('POST');
      expect(pending.request.body).toEqual({ marketType, offset, limit });
      expect(pending.request.timeout).toBe(50_000);
      return pending;
    };
    const fail = () => http.expectOne('/api/manualOkxScan').flush(
      { errors: [{ message: 'OKX EEA rate limit exceeded' }] }, { status: 502, statusText: 'Bad Gateway' },
    );
    const completedScan = () => {
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 1, { signals: [signal('OLD', 'SPOT', 1)] }));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      return fixture.componentInstance.manualScanResult;
    };

    beforeEach(async () => {
      await TestBed.configureTestingModule({
        imports: [DashboardComponent], providers: [provideHttpClient(), provideHttpClientTesting()],
      }).compileComponents();
      fixture = TestBed.createComponent(DashboardComponent);
      http = TestBed.inject(HttpTestingController);
      fixture.detectChanges();
      http.expectOne('/api/health').flush({ status: 'ok' });
      http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
      http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });
      completeInitialAutomaticScan(http);
      fixture.componentInstance.stopAutomaticScan();
    });

    afterEach(() => {
      fixture.destroy();
      http.match((req) => req.url !== '/api/manualOkxScan');
      http.verify();
      vi.useRealTimers();
    });

    it('scans sequential pages only on click, discovers totals, and aggregates and sorts results', () => {
      http.expectNone('/api/manualOkxScan');
      const button = fixture.nativeElement.querySelector('.scan-button') as HTMLButtonElement;
      button.click();
      fixture.detectChanges();
      expect(button.disabled).toBe(true);
      expect(fixture.nativeElement.textContent).toContain('0 / 0 instruments');
      expect(fixture.nativeElement.textContent).toContain('Discovering total');
      const first = request('SPOT', 0);
      fixture.componentInstance.runManualScan();
      http.expectNone('/api/manualOkxScan');
      first.flush(batch('SPOT', 0, 25, 26, {
        signals: [signal('BTC-USDC', 'SPOT', 0.8)], skippedInstruments: [{ instrument: 'SKIP', reason: 'short history' }],
      }));
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('25 / 26 instruments');
      request('SPOT', 25).flush(batch('SPOT', 25, 1, 26, { errors: [{ scope: 'instrument', instrument: 'ERR', message: 'failed' }] }));
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('26 / 26 instruments');
      expect(fixture.nativeElement.textContent).toContain('Discovering total');
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 25, 26, { signals: [signal('PERP', 'UM_XPERP', -4)] }));
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('51 / 52 instruments');
      expect(fixture.nativeElement.textContent).toContain('98%');
      expect(fixture.nativeElement.textContent).not.toContain('Discovering total');
      request('UM_XPERP', 25).flush(batch('UM_XPERP', 25, 1, 26, { signals: [signal('PERP2', 'UM_XPERP', 2)] }));
      fixture.detectChanges();
      expect(button.disabled).toBe(false);
      expect(fixture.componentInstance.manualScanResult?.signals.map((item) => item.instrument)).toEqual(['PERP', 'PERP2', 'BTC-USDC']);
      expect(fixture.componentInstance.manualScanResult?.skippedInstruments).toEqual([{ instrument: 'SKIP', reason: 'short history' }]);
      expect(fixture.componentInstance.manualScanResult?.errors).toEqual([{ scope: 'instrument', instrument: 'ERR', message: 'failed' }]);
      expect(fixture.nativeElement.textContent).toContain('Instruments checked: 52');
      expect(fixture.nativeElement.textContent).toContain('Signals: 1 (selected market)');
      expect(fixture.nativeElement.textContent).toContain('Skipped: 1');
      expect(fixture.nativeElement.textContent).toContain('SKIP: short history');
      expect(fixture.nativeElement.textContent).toContain('Errors: 1');
      expect(fixture.nativeElement.textContent).toContain('1,200 USDC');
      expect(fixture.nativeElement.textContent).toContain(timestamp);
      http.expectNone('/api/manualOkxScan');
    });

    it('uses the configured batch size and handles empty markets', () => {
      fixture.componentInstance.manualScanBatchSize = 3;
      fixture.componentInstance.runManualScan();
      request('SPOT', 0, 3).flush(batch('SPOT', 0, 0, 0));
      request('UM_XPERP', 0, 3).flush(batch('UM_XPERP', 0, 0, 0));
      fixture.detectChanges();
      expect(fixture.componentInstance.manualScanResult?.instrumentsChecked).toBe(0);
      expect(fixture.componentInstance.manualScanTotalDiscovered).toBe(true);
      expect(fixture.nativeElement.textContent).toContain('No momentum signals detected');
    });

    it('merges manual signals into activity and alerts without replacing live signals or duplicating candles', () => {
      const liveSignal = {
        type: 'PUMP' as const, instrument: 'LIVE-USDC', timestamp: Date.parse(timestamp), turnover: 500,
        status: 'WATCH' as const, expiresAt: Date.parse(timestamp) + 60_000,
        volumeRatio: 1.8, priceChangePercent: 0.9, windowSeconds: 5, marketType: 'SPOT' as const,
      };
      fixture.componentInstance.signals = [liveSignal];
      fixture.componentInstance.liveActivityEvents = [{ timestamp: Date.parse(timestamp), type: 'SYSTEM', message: 'Live feed remains active' }];

      const manualSignal = (candleTimestamp: string) => ({
        ...signal('MANUAL-USDC', 'SPOT', -1.25), timestamp: candleTimestamp,
      });
      const scan = (signals: ReturnType<typeof manualSignal>[]) => {
        fixture.componentInstance.runManualScan();
        request('SPOT', 0).flush(batch('SPOT', 0, 1, 1, { signals }));
        request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
        fixture.detectChanges();
      };

      scan([manualSignal(timestamp), manualSignal(timestamp)]);
      scan([manualSignal(timestamp)]);
      const laterCandle = '2026-12-19T12:01:00.000Z';
      scan([manualSignal(laterCandle)]);

      const component = fixture.componentInstance;
      expect(component.signals).toEqual([liveSignal]);
      expect(component.pumpDumpAlerts.map((item) => item.source)).toEqual([
        'Manual Scanner', 'Live Scanner', 'Manual Scanner',
      ]);
      expect(component.activityEvents.some((event) => event.message === 'Live feed remains active')).toBe(true);
      const manualEvents = component.activityEvents.filter((event) => event.source === 'Manual Scanner');
      expect(manualEvents).toHaveLength(2);
      const laterEvent = manualEvents.find((event) => event.timestamp === Date.parse(laterCandle));
      expect(laterEvent?.instrument).toBe('MANUAL-USDC');
      expect(laterEvent?.marketType).toBe('SPOT');
      expect(laterEvent?.message).toContain('DUMP');
      expect(laterEvent?.message).toContain('-1.25%');
      expect(laterEvent?.message).toContain('volume 2×');

      const alertRows = fixture.nativeElement.querySelectorAll('.alerts-panel tbody tr') as NodeListOf<HTMLTableRowElement>;
      expect(Array.from(alertRows, (row) => row.cells[0].textContent?.trim())).toEqual([
        'Manual Scanner', 'Live Scanner', 'Manual Scanner',
      ]);
      expect(fixture.nativeElement.textContent).toContain('Manual Scanner');
      expect(fixture.nativeElement.textContent).toContain('Live feed remains active');
      expect(fixture.nativeElement.textContent).toContain('SPOT ·');
      expect(fixture.nativeElement.textContent).toContain('DUMP · -1.25%');
    });

    it('shows only SPOT manual signals in SPOT mode and keeps UM_XPERP signals isolated', () => {
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 1, { signals: [signal('SPOT-ONLY', 'SPOT', 1.1)] }));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 1, 1, { signals: [signal('PERP-ONLY', 'UM_XPERP', -2.2)] }));
      fixture.detectChanges();

      const text = fixture.nativeElement.textContent ?? '';
      expect(text).toContain('SPOT-ONLY');
      expect(text).not.toContain('PERP-ONLY');
      expect(fixture.componentInstance.pumpDumpAlerts.every((alert) => alert.marketType === 'SPOT')).toBe(true);
      expect(fixture.componentInstance.activityEvents
        .filter((event) => event.source === 'Manual Scanner')
        .every((event) => event.marketType === 'SPOT')).toBe(true);
    });

    it('shows only UM_XPERP manual signals after switching market and prevents stale SPOT manual alerts', () => {
      const market = TestBed.inject(MarketSelectionService);
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 1, { signals: [signal('SPOT-A', 'SPOT', 0.9)] }));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 1, 1, { signals: [signal('PERP-A', 'UM_XPERP', -1.4)] }));
      fixture.detectChanges();

      market.setMarketType('UM_XPERP');
      const oldSignals = http.expectOne((request) => request.url === '/api/okx/signals' && request.params.get('marketType') === 'UM_XPERP');
      const oldActivity = http.expectOne((request) => request.url === '/api/okx/activity' && request.params.get('marketType') === 'UM_XPERP');
      oldSignals.flush({ data: [] });
      oldActivity.flush({ data: { events: [], counters: { wsStatus: 'CONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 } } });
      fixture.detectChanges();

      const text = fixture.nativeElement.textContent ?? '';
      expect(text).toContain('PERP-A');
      expect(text).not.toContain('SPOT-A');
      expect(fixture.componentInstance.pumpDumpAlerts.every((alert) => alert.marketType === 'UM_XPERP')).toBe(true);
      expect(fixture.componentInstance.activityEvents
        .filter((event) => event.source === 'Manual Scanner')
        .every((event) => event.marketType === 'UM_XPERP')).toBe(true);
    });

    it('rejects invalid configured batch sizes without sending a request', () => {
      for (const size of [0, -1, 1.5, 26, NaN, Infinity]) {
        fixture.componentInstance.manualScanBatchSize = size;
        fixture.componentInstance.runManualScan();
        expect(fixture.componentInstance.manualScanLoading).toBe(false);
        expect(fixture.componentInstance.manualScanError).toContain('Invalid batch size');
        http.expectNone('/api/manualOkxScan');
      }
    });

    it('retries the same failed batch after bounded delays and succeeds without duplicating results', () => {
      vi.useFakeTimers();
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 2, { signals: [signal('ONE', 'SPOT', 1)] }));
      fail();
      vi.advanceTimersByTime(999);
      http.expectNone('/api/manualOkxScan');
      vi.advanceTimersByTime(1);
      request('SPOT', 1).flush(batch('SPOT', 1, 1, 2));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      expect(fixture.componentInstance.manualScanResult?.instrumentsChecked).toBe(2);
      expect(fixture.componentInstance.manualScanResult?.signals.length).toBe(1);
    });

    it('exhausts retries and preserves the previous completed scan', () => {
      const previous = completedScan();
      vi.useFakeTimers();
      fixture.componentInstance.runManualScan();
      fail();
      vi.advanceTimersByTime(1000);
      fail();
      vi.advanceTimersByTime(1999);
      http.expectNone('/api/manualOkxScan');
      vi.advanceTimersByTime(1);
      fail();
      fixture.detectChanges();
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      expect(fixture.componentInstance.manualScanTimestamp).toBe(timestamp);
      expect(fixture.componentInstance.manualScanLoading).toBe(false);
      expect(fixture.nativeElement.textContent).toContain('Manual OKX scan failed: OKX EEA rate limit exceeded');
      vi.advanceTimersByTime(5000);
      http.expectNone('/api/manualOkxScan');
    });

    it('stops without aborting an active batch or allowing a new scan until it settles', () => {
      const previous = completedScan();
      fixture.componentInstance.runManualScan();
      const active = request('SPOT', 0);
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      fixture.detectChanges();
      expect(fixture.nativeElement.textContent).toContain('OLD');
      (fixture.nativeElement.querySelector('.manual-scan-controls button:not(.scan-button)') as HTMLButtonElement).click();
      fixture.detectChanges();
      expect(active.cancelled).toBe(false);
      expect(fixture.componentInstance.manualScanStopping).toBe(true);
      expect(fixture.nativeElement.textContent).toContain('Stopping after the current batch');
      expect((fixture.nativeElement.querySelector('.scan-button') as HTMLButtonElement).disabled).toBe(true);
      fixture.componentInstance.runManualScan();
      http.expectNone('/api/manualOkxScan');
      active.flush(batch('SPOT', 0, 1, 2));
      expect(fixture.componentInstance.manualScanLoading).toBe(false);
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      http.expectNone('/api/manualOkxScan');
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 0, 0));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      expect(fixture.componentInstance.manualScanResult).not.toBe(previous);
    });

    it('stops immediately during backoff and cancels the retry timer', () => {
      const previous = completedScan();
      vi.useFakeTimers();
      fixture.componentInstance.runManualScan();
      fail();
      fixture.componentInstance.stopManualScan();
      expect(fixture.componentInstance.manualScanLoading).toBe(false);
      fixture.componentInstance.runManualScan();
      const restarted = request('SPOT', 0);
      vi.advanceTimersByTime(5000);
      http.expectNone('/api/manualOkxScan');
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      fixture.componentInstance.stopManualScan();
      restarted.flush(batch('SPOT', 0, 0, 0));
    });

    it('does not retry a stopped request that fails', () => {
      vi.useFakeTimers();
      fixture.componentInstance.runManualScan();
      const active = request('SPOT', 0);
      fixture.componentInstance.stopManualScan();
      active.flush('failed', { status: 409, statusText: 'Conflict' });
      expect(fixture.componentInstance.manualScanLoading).toBe(false);
      vi.advanceTimersByTime(5000);
      http.expectNone('/api/manualOkxScan');
    });

    it('rejects malformed, stale, and prematurely completed pagination without replacing previous results', () => {
      const previous = completedScan();
      const badBatches = [
        null, {}, batch('UM_XPERP', 0, 1, 2), batch('SPOT', 1, 1, 2),
        batch('SPOT', 0, 0, 2, { nextOffset: 0 }), batch('SPOT', 0, 1, 2, { nextOffset: 2 }),
        batch('SPOT', 0, 1, 2, { nextOffset: null }), batch('SPOT', 0, 2, 2, { batchComplete: false }),
        batch('SPOT', 0, 1, 2, { signals: null }), batch('SPOT', 0, -1, 2),
      ];
      for (const invalid of badBatches) {
        fixture.componentInstance.runManualScan();
        request('SPOT', 0).flush(invalid);
        expect(fixture.componentInstance.manualScanLoading).toBe(false);
        expect(fixture.componentInstance.manualScanError).toContain('Invalid batch response or pagination');
        expect(fixture.componentInstance.manualScanResult).toBe(previous);
        http.expectNone('/api/manualOkxScan');
      }
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 2));
      request('SPOT', 1).flush(batch('SPOT', 1, 1, 3));
      expect(fixture.componentInstance.manualScanError).toContain('Invalid batch response or pagination');
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      http.expectNone('/api/manualOkxScan');
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 3));
      request('SPOT', 1).flush(batch('SPOT', 1, 1, 3, { nextOffset: 1 }));
      expect(fixture.componentInstance.manualScanError).toContain('Invalid batch response or pagination');
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
      http.expectNone('/api/manualOkxScan');
      fixture.componentInstance.runManualScan();
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 2));
      request('SPOT', 1).flush(batch('SPOT', 1, 1, 2, { universeVersion: 'changed' }));
      expect(fixture.componentInstance.manualScanError).toContain('Invalid batch response or pagination');
      expect(fixture.componentInstance.manualScanResult).toBe(previous);
    });

    it('cancels the active request and any retry timer on destruction', () => {
      vi.useFakeTimers();
      fixture.componentInstance.runManualScan();
      const active = request('SPOT', 0);
      fixture.destroy();
      expect(active.cancelled).toBe(true);
      fixture = TestBed.createComponent(DashboardComponent);
      fixture.componentInstance.runManualScan();
      fail();
      fixture.destroy();
      vi.advanceTimersByTime(5000);
      http.expectNone('/api/manualOkxScan');
    });
  });

  describe('automatic manual OKX scan loop', () => {
    let fixture: ReturnType<typeof TestBed.createComponent<DashboardComponent>>;
    let http: HttpTestingController;
    const timestamp = '2026-12-19T12:00:00.000Z';
    const batch = (marketType: 'SPOT' | 'UM_XPERP', offset: number, scannedInstruments: number, totalInstruments: number) => ({
      scanTimestamp: timestamp, marketType, offset, scannedInstruments, totalInstruments, universeVersion: 'auto-version',
      nextOffset: offset + scannedInstruments < totalInstruments ? offset + scannedInstruments : null,
      batchComplete: true, signals: [], skippedInstruments: [], errors: [],
    });
    const request = (marketType: 'SPOT' | 'UM_XPERP', offset: number) => {
      const pending = http.expectOne('/api/manualOkxScan');
      expect(pending.request.body).toEqual({ marketType, offset, limit: 25 });
      return pending;
    };

    beforeEach(async () => {
      await TestBed.configureTestingModule({
        imports: [DashboardComponent], providers: [provideHttpClient(), provideHttpClientTesting()],
      }).compileComponents();
      fixture = TestBed.createComponent(DashboardComponent);
      http = TestBed.inject(HttpTestingController);
    });

    afterEach(() => {
      vi.useRealTimers();
      fixture.destroy();
      http.match(() => true);
      http.verify();
    });

    it('starts immediately, serializes batches, and waits 30 seconds after completing both markets', async () => {
      vi.useFakeTimers();
      const component = fixture.componentInstance;
      component.startAutomaticScan();
      expect(component.autoScanStatus).toBe('Checking backend');
      http.expectOne('/api/health').flush({ status: 'ok' });
      expect(component.autoScanStatus).toBe('Scanning');
      request('SPOT', 0).flush(batch('SPOT', 0, 1, 2));
      request('SPOT', 1).flush(batch('SPOT', 1, 1, 2));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      await Promise.resolve();
      expect(component.manualScanResult?.instrumentsChecked).toBe(2);
      expect(component.autoScanLastCompletedAt).toBe(timestamp);
      expect(component.autoScanStatus).toBe('Waiting');
      await vi.advanceTimersByTimeAsync(29_999);
      http.expectNone('/api/manualOkxScan');
      await vi.advanceTimersByTimeAsync(1);
      request('SPOT', 0).flush(batch('SPOT', 0, 0, 0));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      await Promise.resolve();
      expect(component.manualScanResult?.instrumentsChecked).toBe(0);
      component.stopAutomaticScan();
      http.expectNone('/api/manualOkxScan');
    });

    it('uses 60 seconds when selected during a scan and aborts the active request on Stop', async () => {
      vi.useFakeTimers();
      const component = fixture.componentInstance;
      component.startAutomaticScan();
      http.expectOne('/api/health').flush({ status: 'ok' });
      component.setAutoScanInterval(60);
      request('SPOT', 0).flush(batch('SPOT', 0, 0, 0));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      await Promise.resolve();
      const completed = component.manualScanResult;
      expect(component.autoScanStatus).toBe('Waiting');
      await vi.advanceTimersByTimeAsync(59_999);
      http.expectNone('/api/manualOkxScan');
      await vi.advanceTimersByTimeAsync(1);
      const active = request('SPOT', 0);
      component.stopAutomaticScan();
      expect(active.cancelled).toBe(true);
      expect(component.manualScanResult).toBe(completed);
      expect(component.autoScanStatus).toBe('Stopped');
      await vi.advanceTimersByTimeAsync(120_000);
      http.expectNone('/api/manualOkxScan');
    });

    it('stops during the waiting period without starting another scan', async () => {
      vi.useFakeTimers();
      const component = fixture.componentInstance;
      component.startAutomaticScan();
      http.expectOne('/api/health').flush({ status: 'ok' });
      request('SPOT', 0).flush(batch('SPOT', 0, 0, 0));
      request('UM_XPERP', 0).flush(batch('UM_XPERP', 0, 0, 0));
      await Promise.resolve();
      component.stopAutomaticScan();
      await vi.advanceTimersByTimeAsync(120_000);
      expect(component.autoScanRunning).toBe(false);
      http.expectNone('/api/manualOkxScan');
    });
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
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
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
      completeInitialAutomaticScan(http);
      fixture.componentInstance.stopAutomaticScan();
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

  it('renders combined agreement and conflict rows', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
    http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });

    fixture.componentInstance.setSignalMode('COMBINED');
    fixture.detectChanges();

    const momentum = http.expectOne((req) => req.url === '/api/okx/signals' && req.params.get('marketType') === 'SPOT' && req.params.get('status') === 'ALL');
    const scalping = http.expectOne((req) => req.url === '/api/okx/scalping-signals' && req.params.get('marketType') === 'SPOT');
    momentum.flush({ data: [
      { type: 'PUMP', status: 'CONFIRMED', instrument: 'BTC-USDC', timestamp: 1700000000000, expiresAt: 1700000060000, turnover: 1000, volumeRatio: 2, priceChangePercent: 1.1, windowSeconds: 5, marketType: 'SPOT' },
      { type: 'DUMP', status: 'WATCH', instrument: 'ETH-USDC', timestamp: 1700000001000, expiresAt: 1700000061000, turnover: 900, volumeRatio: 1.9, priceChangePercent: -0.8, windowSeconds: 5, marketType: 'SPOT' },
    ] });
    scalping.flush({ data: [
      { instrument: 'BTC-USDC', marketType: 'SPOT', direction: 'LONG', score: 88, level: 'CONFIRMED', priceChangePercent: 0.6, relativeVolume: 2.2, delta: 0.41, cvdDirection: 'UP', spreadPercent: 0.02, coveragePercent: 93, timestamp: 1700000002000, turnoverEstimated: false },
      { instrument: 'ETH-USDC', marketType: 'SPOT', direction: 'LONG', score: 76, level: 'SETUP', priceChangePercent: 0.4, relativeVolume: 1.6, delta: 0.25, cvdDirection: 'UP', spreadPercent: 0.03, coveragePercent: 91, timestamp: 1700000003000, turnoverEstimated: false },
    ] });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('OKX Combined Signals');
    const rows = fixture.nativeElement.querySelectorAll('.alerts-panel tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(rows.length).toBe(2);
    expectCellLabelsToMatchHeaders(fixture.nativeElement.querySelector('.alerts-panel table') as HTMLTableElement);
    expect(Array.from(rows, (row) => row.cells[0].textContent?.trim())).toEqual(['ETH-USDC', 'BTC-USDC']);
    expect(Array.from(rows, (row) => row.cells[7].textContent?.trim())).toEqual(['CONFLICT', 'AGREEMENT']);
    expect(rows[0].querySelector('.combined-agreement-conflict')).toBeTruthy();
    expect(rows[1].querySelector('.combined-agreement-agreement')).toBeTruthy();
    fixture.destroy();
    http.verify();
  });

  it('renders momentum-only, scalping-only, market isolation, and expired-safe combined rows', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
    http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });

    fixture.componentInstance.setSignalMode('COMBINED');
    fixture.detectChanges();

    http.expectOne((req) => req.url === '/api/okx/signals' && req.params.get('status') === 'ALL').flush({ data: [
      { type: 'PUMP', status: 'CONFIRMED', instrument: 'MOM-ONLY', timestamp: 1700000000001, expiresAt: 1700000060001, turnover: 700, volumeRatio: 1.7, priceChangePercent: 0.5, windowSeconds: 5, marketType: 'SPOT' },
      { type: 'PUMP', status: 'EXPIRED', instrument: 'EXPIRED-MOM', timestamp: 1700000000002, expiresAt: 1700000001000, turnover: 800, volumeRatio: 1.8, priceChangePercent: 0.7, windowSeconds: 5, marketType: 'SPOT' },
      { type: 'DUMP', status: 'CONFIRMED', instrument: 'PERP-MOM', timestamp: 1700000000003, expiresAt: 1700000060003, turnover: 900, volumeRatio: 1.9, priceChangePercent: -1.2, windowSeconds: 5, marketType: 'UM_XPERP' },
    ] });
    http.expectOne((req) => req.url === '/api/okx/scalping-signals').flush({ data: [
      { instrument: 'SCALP-ONLY', marketType: 'SPOT', direction: 'BUY', score: 52, level: 'WATCH', priceChangePercent: 0.2, relativeVolume: 1.2, delta: 0.1, cvdDirection: 'UP', spreadPercent: 0.02, coveragePercent: 83, timestamp: 1700000002000, turnoverEstimated: false },
      { instrument: 'EXPIRED-MOM', marketType: 'SPOT', direction: 'LONG', score: 79, level: 'CONFIRMED', priceChangePercent: 0.8, relativeVolume: 2.1, delta: 0.4, cvdDirection: 'UP', spreadPercent: 0.01, coveragePercent: 95, timestamp: 1700000003000, turnoverEstimated: false },
      { instrument: 'PERP-MOM', marketType: 'UM_XPERP', direction: 'SHORT', score: 81, level: 'CONFIRMED', priceChangePercent: -0.9, relativeVolume: 2.3, delta: -0.31, cvdDirection: 'DOWN', spreadPercent: 0.03, coveragePercent: 92, timestamp: 1700000004000, turnoverEstimated: true },
    ] });
    fixture.detectChanges();

    const rows = fixture.nativeElement.querySelectorAll('.alerts-panel tbody tr') as NodeListOf<HTMLTableRowElement>;
    expect(Array.from(rows, (row) => row.cells[0].textContent?.trim())).toEqual(['EXPIRED-MOM', 'SCALP-ONLY', 'MOM-ONLY']);
    expect(Array.from(rows, (row) => row.cells[7].textContent?.trim())).toEqual(['SCALPING ONLY', 'SCALPING ONLY', 'MOMENTUM ONLY']);
    expect(fixture.nativeElement.textContent).not.toContain('PERP-MOM');
    fixture.destroy();
    http.verify();
  });

  it('shows empty combined results safely', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.detectChanges();
    http.expectOne('/api/health').flush({ status: 'ok' });
    completeInitialAutomaticScan(http);
    fixture.componentInstance.stopAutomaticScan();
    http.expectOne((req) => req.url === '/api/okx/signals').flush({ data: [] });
    http.expectOne((req) => req.url === '/api/okx/activity').flush({ data: { events: [] } });

    fixture.componentInstance.setSignalMode('COMBINED');
    fixture.detectChanges();

    http.expectOne((req) => req.url === '/api/okx/signals' && req.params.get('status') === 'ALL').flush({ data: [] });
    http.expectOne((req) => req.url === '/api/okx/scalping-signals').flush({ data: [] });
    fixture.detectChanges();

    expect(fixture.nativeElement.textContent).toContain('No combined signals available.');
    fixture.destroy();
    http.verify();
  });
});
