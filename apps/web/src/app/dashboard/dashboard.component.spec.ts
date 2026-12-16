import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { TestBed } from '@angular/core/testing';
import { DashboardComponent } from './dashboard.component';

describe('DashboardComponent', () => {
  it('renders asynchronous scanner responses without a user event', async () => {
    await TestBed.configureTestingModule({
      imports: [DashboardComponent],
      providers: [provideHttpClient(), provideHttpClientTesting()],
    }).compileComponents();
    const fixture = TestBed.createComponent(DashboardComponent);
    const http = TestBed.inject(HttpTestingController);
    fixture.autoDetectChanges();

    http.expectOne('/api/health').flush({ status: 'ok' });
    http.expectOne('/api/okx/signals').flush({ data: [] });
    http.expectOne('/api/okx/activity').flush({ data: {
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
    http.expectOne('/api/okx/signals').flush({ data: [] });
    http.expectOne('/api/okx/activity').flush({ data: {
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
});