import { CommonModule } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectorRef, Component, ElementRef, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { BehaviorSubject, EMPTY, Subscription, catchError, combineLatest, interval, map, startWith, switchMap } from 'rxjs';
import { MarketSelectionService, MarketType } from '../market-selection.service';

interface OkxSignal {
  type: 'PUMP' | 'DUMP';
  instrument: string;
  timestamp: number;
  turnover: number;
  volumeRatio: number;
  priceChangePercent: number;
  windowSeconds: number;
  marketType?: MarketType;
}

type SignalMode = 'PUMP_DUMP' | 'SCALPING';

interface ScalpingSignal {
  instrument: string;
  marketType: MarketType;
  direction: 'BUY' | 'LONG' | 'SHORT';
  score: number;
  level: 'WATCH' | 'SETUP' | 'CONFIRMED';
  priceChangePercent: number;
  relativeVolume: number;
  delta: number;
  cvdDirection: 'UP' | 'DOWN' | 'FLAT' | null;
  spreadPercent: number | null;
  coveragePercent: number;
  timestamp: number;
  turnoverEstimated: boolean;
}

interface ApiEnvelope<T> {
  data: T;
}

type ActivityType = 'SYSTEM' | 'TRADE_FLOW' | 'ANALYSIS' | 'FILTER' | 'SIGNAL';

interface OkxActivityEvent {
  timestamp: number;
  type: ActivityType;
  instrument?: string;
  message: string;
}

interface OkxActivityCounters {
  wsStatus: 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
  receivedTrades: number;
  activeInstruments: number;
  pumpAlerts: number;
  dumpAlerts: number;
}

interface OkxDetectionConfig {
  windowSeconds: number;
  minPriceChangePercent: number;
  minVolumeRatio: number;
  minTurnover: number;
  minTradeCount: number;
  baselineSamples: number;
  cooldownMs: number;
}

interface OkxActivityPayload {
  events: OkxActivityEvent[];
  counters: OkxActivityCounters;
  detection: OkxDetectionConfig | null;
}

@Component({
  selector: 'app-dashboard',
  standalone: true,
  imports: [CommonModule],
  template: `
    <section class="card">
      <h1>Trading Platform MVP</h1>
      <p>Backend status: {{ backendStatus }}</p>

      <details class="dashboard-panel" #activityPanel [open]="activityPanelOpen" (toggle)="savePanelState('activity', activityPanel.open)">
        <summary><h2>OKX Live Activity</h2></summary>
        <div class="panel-content activity-panel">

      <p *ngIf="activityError" class="error">Failed to load OKX activity. Retrying…</p>

      <div class="counters">
        <span class="counter"><strong>WS</strong>: {{ activityCounters.wsStatus }}</span>
        <span class="counter"><strong>Trades</strong>: {{ formatNumber(activityCounters.receivedTrades, 0) }}</span>
        <span class="counter"><strong>Active Instruments</strong>: {{ formatNumber(activityCounters.activeInstruments, 0) }}</span>
        <span class="counter"><strong>PUMP</strong>: {{ formatNumber(activityCounters.pumpAlerts, 0) }}</span>
        <span class="counter"><strong>DUMP</strong>: {{ formatNumber(activityCounters.dumpAlerts, 0) }}</span>
      </div>

      <div *ngIf="detectionConfig as config; else noDetectionConfig" class="detection-settings" aria-label="PUMP and DUMP detection parameters">
        <strong>Detection criteria</strong>
        <span>Window: {{ config.windowSeconds }}s</span>
        <span>PUMP: ≥ +{{ formatNumber(config.minPriceChangePercent, 4) }}%</span>
        <span>DUMP: ≤ −{{ formatNumber(config.minPriceChangePercent, 4) }}%</span>
        <span>Turnover ratio: ≥ {{ formatNumber(config.minVolumeRatio, 4) }}×</span>
        <span>Turnover: ≥ {{ formatNumber(config.minTurnover, 4) }} USDC</span>
        <span>Trades: ≥ {{ config.minTradeCount }}</span>
        <span>Baseline: median of {{ config.baselineSamples }} completed windows</span>
        <span>Cooldown: {{ formatNumber(config.cooldownMs / 1000, 3) }}s per instrument/direction</span>
      </div>
      <ng-template #noDetectionConfig>
        <div class="detection-settings">Detection criteria unavailable — scanner configuration not received.</div>
      </ng-template>

      <div class="activity-controls">
        <button type="button" class="mini-btn" (click)="toggleAutoScroll()">
          {{ autoScrollPaused ? 'Resume Auto-Scroll' : 'Pause Auto-Scroll' }}
        </button>
      </div>

      <div class="activity-log" #activityLog>
        <div *ngFor="let event of activityEvents" class="activity-row" [ngClass]="eventClass(event.type)">
          <span class="event-ts">{{ formatTimestamp(event.timestamp) }}</span>
          <span class="event-type">{{ eventIcon(event.type) }} {{ event.type }}</span>
          <span class="event-inst">{{ event.instrument ?? '—' }}</span>
          <span class="event-msg">{{ event.message }}</span>
        </div>
        <div *ngIf="activityEvents.length === 0" class="activity-empty">No activity yet.</div>
      </div>
        </div>
      </details>

      <details class="dashboard-panel" #alertsPanel [open]="alertsPanelOpen" (toggle)="savePanelState('alerts', alertsPanel.open)">
        <summary><h2>OKX {{ signalMode === 'PUMP_DUMP' ? 'PUMP/DUMP Alerts' : 'Scalping Signals' }}</h2></summary>
        <div class="panel-content alerts-panel">

      <label>Mode
        <select class="mini-btn" aria-label="Signal mode" [value]="signalMode" (change)="setSignalMode($any($event.target).value)">
          <option value="PUMP_DUMP">PUMP/DUMP</option>
          <option value="SCALPING">Scalping</option>
        </select>
      </label>

      <ng-container *ngIf="signalMode === 'PUMP_DUMP'; else scalpingPanel">
      <p *ngIf="signalsError" class="error">Failed to load OKX signals. Retrying…</p>

      <p *ngIf="!signalsError && signals.length === 0 && !activityError && activityCounters.wsStatus === 'CONNECTED' && activityCounters.receivedTrades > 0">No PUMP/DUMP detected — scanner receiving trades</p>
      <p *ngIf="!signalsError && signals.length === 0 && (activityError || activityCounters.wsStatus !== 'CONNECTED' || activityCounters.receivedTrades === 0)">No PUMP/DUMP detected. Scanner connection or trade feed not confirmed.</p>

      <div *ngIf="signals.length > 0" class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Timestamp</th>
              <th>Instrument</th>
              <th>Type</th>
              <th>Price Change %</th>
              <th>Volume Ratio</th>
              <th>Turnover</th>
              <th>Window (s)</th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let signal of signals">
              <td>{{ formatTimestamp(signal.timestamp) }}</td>
              <td>{{ signal.instrument }}</td>
              <td>{{ signal.type }}</td>
              <td>{{ formatNumber(signal.priceChangePercent, 2) }}</td>
              <td>{{ formatNumber(signal.volumeRatio, 2) }}</td>
              <td>{{ formatNumber(signal.turnover, 2) }}</td>
              <td>{{ signal.windowSeconds }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      </ng-container>

      <ng-template #scalpingPanel>
        <p *ngIf="signalsLoading">Loading scalping signals…</p>
        <p *ngIf="signalsError" class="error">Failed to load OKX scalping signals. Retrying…</p>
        <p *ngIf="!signalsLoading && !signalsError && scalpingSignals.length === 0">No scalping signals available.</p>
        <div *ngIf="scalpingSignals.length > 0" class="table-wrap">
          <table>
            <thead><tr>
              <th>Timestamp</th><th>Instrument</th><th>Market</th><th>Direction</th><th>Score</th><th>Level</th>
              <th>Price Change %</th><th>Relative Volume</th><th>Delta (ratio)</th><th>CVD Direction</th>
              <th>Spread %</th><th>Coverage %</th><th>Turnover Estimate</th>
            </tr></thead>
            <tbody>
              <tr *ngFor="let signal of scalpingSignals">
                <td>{{ formatScalpingTimestamp(signal.timestamp) }}</td>
                <td>{{ signal.instrument || 'NA' }}</td><td>{{ signal.marketType || 'NA' }}</td>
                <td>{{ signal.direction || 'NA' }}</td><td>{{ formatScalpingNumber(signal.score) }}</td>
                <td>{{ signal.level || 'NA' }}</td><td>{{ formatScalpingNumber(signal.priceChangePercent) }}</td>
                <td>{{ formatScalpingNumber(signal.relativeVolume) }}</td><td>{{ formatScalpingNumber(signal.delta) }}</td>
                <td>{{ signal.cvdDirection || 'NA' }}</td><td>{{ formatScalpingNumber(signal.spreadPercent) }}</td>
                <td>{{ formatScalpingNumber(signal.coveragePercent) }}</td>
                <td>{{ signal.turnoverEstimated === true ? 'Estimated' : signal.turnoverEstimated === false ? 'Not estimated' : 'NA' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <p *ngIf="hasEstimatedTurnover">Estimated turnover: turnover used for these signals is an estimate, not a directly measured value.</p>
      </ng-template>
        </div>
      </details>
    </section>
  `,
  styles: [
    `
      :host {
        display: block;
      }

      .card {
        padding: 2rem;
        border-radius: 16px;
        background: var(--app-surface);
        box-shadow: 0 10px 30px rgba(15, 23, 42, 0.08);
      }

      h1 {
        margin: 0 0 0.75rem;
        font-size: clamp(2rem, 3vw, 2.8rem);
      }

      p {
        margin: 0;
        font-size: 1.1rem;
      }

      h2 {
        display: inline;
        font-size: 1.5rem;
      }

      .dashboard-panel {
        margin-top: 1.5rem;
      }

      summary {
        cursor: pointer;
      }

      .panel-content {
        box-sizing: border-box;
        margin-top: 0.75rem;
        min-height: 100px;
        overflow: auto;
        resize: vertical;
      }

      .activity-panel {
        display: flex;
        flex-direction: column;
        height: 380px;
      }

      .alerts-panel {
        height: 240px;
      }

      .error {
        color: var(--app-error);
      }

      .table-wrap {
        margin-top: 0.75rem;
        overflow-x: auto;
      }

      .counters {
        margin-top: 0.5rem;
        display: flex;
        gap: 0.75rem;
        flex-wrap: wrap;
      }

      .counter {
        background: var(--app-surface-muted);
        border-radius: 999px;
        padding: 0.25rem 0.75rem;
        font-size: 0.85rem;
      }

      .detection-settings {
        display: flex;
        flex-wrap: wrap;
        gap: 0.35rem 1rem;
        margin-top: 0.75rem;
        color: var(--app-muted);
        font-size: 0.85rem;
      }

      .activity-controls {
        margin-top: 0.75rem;
      }

      .mini-btn {
        border: 1px solid var(--app-button-border);
        background: var(--app-surface);
        color: var(--app-text);
        border-radius: 6px;
        padding: 0.25rem 0.5rem;
        cursor: pointer;
      }

      .activity-log {
        margin-top: 0.5rem;
        border: 1px solid var(--app-border);
        border-radius: 8px;
        flex: 1;
        min-height: 0;
        overflow: auto;
        font-size: 0.85rem;
        background: var(--app-log-background);
      }

      .activity-row {
        display: grid;
        grid-template-columns: 220px 140px 140px 1fr;
        gap: 0.5rem;
        padding: 0.35rem 0.5rem;
        border-bottom: 1px solid var(--app-row-border);
      }

      .activity-empty {
        padding: 0.75rem;
        color: var(--app-subtle);
      }

      .event-system .event-type { color: var(--app-event-system); }
      .event-trade-flow .event-type { color: var(--app-event-trade); }
      .event-analysis .event-type { color: var(--app-event-analysis); }
      .event-filter .event-type { color: var(--app-event-filter); }
      .event-signal .event-type { color: var(--app-event-signal); }

      table {
        width: 100%;
        border-collapse: collapse;
        font-size: 0.95rem;
      }

      th,
      td {
        padding: 0.5rem;
        border-bottom: 1px solid var(--app-border);
        text-align: left;
        white-space: nowrap;
      }
    `,
  ],
})
export class DashboardComponent implements OnInit, OnDestroy {
  @ViewChild('activityLog') activityLogRef?: ElementRef<HTMLDivElement>;

  backendStatus = 'Checking...';
  signals: OkxSignal[] = [];
  scalpingSignals: ScalpingSignal[] = [];
  signalsError = false;
  signalsLoading = false;
  activityEvents: OkxActivityEvent[] = [];
  detectionConfig: OkxDetectionConfig | null = null;
  activityCounters: OkxActivityCounters = {
    wsStatus: 'DISCONNECTED',
    receivedTrades: 0,
    activeInstruments: 0,
    pumpAlerts: 0,
    dumpAlerts: 0,
  };
  activityError = false;
  autoScrollPaused = false;
  activityPanelOpen = this.readPanelState('activity');
  alertsPanelOpen = this.readPanelState('alerts');
  private signalsSubscription?: Subscription;
  private activitySubscription?: Subscription;
  private readonly signalModeSelection = new BehaviorSubject<SignalMode>('PUMP_DUMP');

  get signalMode(): SignalMode { return this.signalModeSelection.value; }
  get hasEstimatedTurnover(): boolean { return this.scalpingSignals.some((signal) => signal.turnoverEstimated === true); }

  setSignalMode(mode: string): void {
    if ((mode === 'PUMP_DUMP' || mode === 'SCALPING') && mode !== this.signalMode) this.signalModeSelection.next(mode);
  }

  constructor(private readonly http: HttpClient, private readonly changeDetector: ChangeDetectorRef, private readonly marketSelection: MarketSelectionService) {}

  ngOnInit(): void {
    this.http
      .get<{ status: string }>('/api/health')
      .subscribe({
        next: (response) => {
          this.backendStatus = response.status === 'ok' ? 'OK' : response.status;
          this.changeDetector.markForCheck();
        },
        error: () => {
          this.backendStatus = 'ERROR';
          this.changeDetector.markForCheck();
        },
      });

    this.signalsSubscription = combineLatest([this.marketSelection.marketType$, this.signalModeSelection])
      .pipe(switchMap(([marketType, mode]) => {
        this.signals = [];
        this.scalpingSignals = [];
        this.signalsError = false;
        this.signalsLoading = mode === 'SCALPING';
        this.changeDetector.markForCheck();
        const params = new HttpParams().set('marketType', marketType);
        const url = mode === 'SCALPING' ? '/api/okx/scalping-signals' : '/api/okx/signals';
        return interval(2000).pipe(
          startWith(0),
          switchMap(() => this.http.get<ApiEnvelope<OkxSignal[] | ScalpingSignal[]>>(url, { params }).pipe(
            map((response) => ({ response, mode, marketType })),
            catchError(() => {
              this.signalsError = true;
              this.signalsLoading = false;
              if (mode === 'SCALPING') this.scalpingSignals = [];
              this.changeDetector.markForCheck();
              return EMPTY;
            }),
          )),
        );
      }))
      .subscribe(({ response, mode, marketType }) => {
        const payload = this.unwrapData<(OkxSignal | ScalpingSignal)[] | ApiEnvelope<(OkxSignal | ScalpingSignal)[]>>(response);
        const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
        if (mode === 'SCALPING') this.scalpingSignals = (list as ScalpingSignal[]).filter((signal) => signal.marketType === marketType);
        else this.signals = (list as OkxSignal[]).filter((signal) => signal.marketType === marketType);
        this.signalsError = false;
        this.signalsLoading = false;
        this.changeDetector.markForCheck();
      });

    this.activitySubscription = this.marketSelection.marketType$
      .pipe(switchMap((marketType) => {
        this.activityEvents = [];
        this.activityCounters = { wsStatus: 'DISCONNECTED', receivedTrades: 0, activeInstruments: 0, pumpAlerts: 0, dumpAlerts: 0 };
        this.detectionConfig = null;
        this.activityError = false;
        this.changeDetector.markForCheck();
        const params = new HttpParams().set('marketType', marketType);
        return interval(2000).pipe(
          startWith(0),
          switchMap(() => this.http.get<ApiEnvelope<OkxActivityPayload>>('/api/okx/activity', { params }).pipe(
            catchError(() => {
              this.activityError = true;
              this.changeDetector.markForCheck();
              return EMPTY;
            }),
          )),
        );
      }))
      .subscribe((response) => {
        const payload = this.unwrapData<OkxActivityPayload | ApiEnvelope<OkxActivityPayload>>(response);
        const data = payload && 'events' in payload ? payload : payload && 'data' in payload ? payload.data : null;
        this.activityEvents = Array.isArray(data?.events) ? data.events : [];
        this.activityCounters = data?.counters ?? this.activityCounters;
        this.detectionConfig = data?.detection ?? null;
        this.activityError = false;
        this.changeDetector.markForCheck();
        this.scrollActivityToBottom();
      });
  }

  ngOnDestroy(): void {
    this.signalsSubscription?.unsubscribe();
    this.activitySubscription?.unsubscribe();
  }

  toggleAutoScroll(): void {
    this.autoScrollPaused = !this.autoScrollPaused;
  }

  savePanelState(panel: 'activity' | 'alerts', open: boolean): void {
    if (panel === 'activity') this.activityPanelOpen = open;
    else this.alertsPanelOpen = open;
    try {
      localStorage.setItem(`okx-dashboard-${panel}-open`, String(open));
    } catch {
      // The panel remains usable when browser storage is unavailable.
    }
  }

  private readPanelState(panel: 'activity' | 'alerts'): boolean {
    try {
      return localStorage.getItem(`okx-dashboard-${panel}-open`) !== 'false';
    } catch {
      return true;
    }
  }

  eventIcon(type: ActivityType): string {
    if (type === 'SYSTEM') return '🖧';
    if (type === 'TRADE_FLOW') return '📈';
    if (type === 'ANALYSIS') return '🧠';
    if (type === 'FILTER') return '⛔';
    return '🚨';
  }

  eventClass(type: ActivityType): string {
    return `event-${type.toLowerCase().replace('_', '-')}`;
  }

  formatTimestamp(timestamp: number): string {
    if (!Number.isFinite(timestamp)) return '-';
    return new Date(timestamp).toISOString();
  }

  formatNumber(value: number, fractionDigits = 4): string {
    if (!Number.isFinite(value)) return '-';
    return value.toLocaleString('en-US', {
      minimumFractionDigits: 0,
      maximumFractionDigits: fractionDigits,
    });
  }

  formatScalpingNumber(value: number | null | undefined): string {
    return typeof value === 'number' && Number.isFinite(value) ? this.formatNumber(value, 4) : 'NA';
  }

  formatScalpingTimestamp(timestamp: number | null | undefined): string {
    return typeof timestamp === 'number' && Number.isFinite(new Date(timestamp).getTime()) ? this.formatTimestamp(timestamp) : 'NA';
  }

  private unwrapData<T>(response: unknown): T | null {
    if (!response || typeof response !== 'object') return null;
    const root = response as { data?: unknown };
    if (root.data === undefined) return null;
    return root.data as T;
  }

  private scrollActivityToBottom(): void {
    if (this.autoScrollPaused) return;
    const node = this.activityLogRef?.nativeElement;
    if (!node) return;
    setTimeout(() => {
      node.scrollTop = node.scrollHeight;
    }, 0);
  }
}
