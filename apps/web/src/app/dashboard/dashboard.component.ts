import { CommonModule } from '@angular/common';
import { HttpClient, HttpParams } from '@angular/common/http';
import { ChangeDetectorRef, Component, ElementRef, HostListener, OnDestroy, OnInit, ViewChild } from '@angular/core';
import { BehaviorSubject, EMPTY, Subscription, catchError, combineLatest, interval, map, startWith, switchMap } from 'rxjs';
import { MarketSelectionService, MarketType } from '../market-selection.service';

interface OkxSignal {
  type: 'PUMP' | 'DUMP';
  status: 'WATCH' | 'CONFIRMED' | 'EXPIRED';
  instrument: string;
  timestamp: number;
  expiresAt: number;
  turnover: number;
  volumeRatio: number;
  priceChangePercent: number;
  windowSeconds: number;
  marketType?: MarketType;
}

interface DashboardPumpDumpAlert {
  type: 'PUMP' | 'DUMP';
  status: 'WATCH' | 'CONFIRMED' | 'EXPIRED';
  instrument: string;
  timestamp: number;
  timestampDisplay: string;
  turnover: number;
  volumeRatio: number;
  priceChangePercent: number;
  windowSeconds?: number;
  marketType?: 'SPOT' | 'UM_XPERP';
  source: 'Live Scanner' | 'Manual Scanner';
}

type SignalMode = 'PUMP_DUMP' | 'SCALPING' | 'COMBINED';
type MomentumSignalStatusFilter = 'ACTIVE' | 'WATCH' | 'CONFIRMED' | 'EXPIRED' | 'ALL';

type CombinedAgreement = 'AGREEMENT' | 'CONFLICT' | 'MOMENTUM ONLY' | 'SCALPING ONLY';

interface CombinedSignalRow {
  instrument: string;
  marketType: MarketType;
  momentumDirection: OkxSignal['type'] | null;
  scalpingDirection: ScalpingSignal['direction'] | null;
  scalpingScore: number | null;
  momentumStatus: OkxSignal['status'] | null;
  timestamp: number | null;
  agreement: CombinedAgreement;
}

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

interface ManualOkxSignal {
  instrument: string;
  marketType: 'SPOT' | 'UM_XPERP';
  direction: 'PUMP' | 'DUMP';
  priceChangePercent: number;
  volumeRatio: number;
  turnover: number;
  turnoverCurrency: 'USDC' | 'USD';
  timestamp: string;
}

interface ManualOkxScanResponse {
  scanTimestamp: string;
  marketType: 'SPOT' | 'UM_XPERP';
  scannedInstruments: number;
  totalInstruments: number;
  universeVersion: string;
  offset: number;
  nextOffset: number | null;
  batchComplete: boolean;
  signals: ManualOkxSignal[];
  skippedInstruments: { instrument: string; reason: string }[];
  errors: { scope: string; instrument?: string; message: string }[];
}

interface ManualOkxScanResult {
  scanTimestamp: string;
  instrumentsDiscovered: { spotUsdc: number; usdUmXperp: number };
  instrumentsChecked: number;
  signals: ManualOkxSignal[];
  skippedInstruments: { instrument: string; reason: string }[];
  errors: { scope: string; instrument?: string; message: string }[];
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
  source?: 'Live Scanner' | 'Manual Scanner';
  marketType?: 'SPOT' | 'UM_XPERP';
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
      <h1>Market Signals</h1>
      <p>Backend status: {{ backendStatus }}</p>
      <label class="market-selector">Market
        <select class="mini-btn" [value]="selectedMarketType" (change)="onMarketChange($any($event.target).value)" aria-label="Signals market">
          <option value="SPOT">USDC Spot</option>
          <option value="UM_XPERP">USD UM X-Perps</option>
        </select>
      </label>

      <details class="dashboard-panel manual-scanner-panel" #manualScannerPanel [open]="manualScannerPanelOpen" (toggle)="savePanelState('manual-scanner', manualScannerPanel.open)">
        <summary><h2>Manual OKX Scanner</h2></summary>
        <div class="panel-content manual-scanner-content">
          <div class="auto-scan-controls" aria-label="Automatic PUMP and DUMP scanning controls">
            <label>Repeat after
              <select class="mini-btn" aria-label="Automatic scan interval" [value]="autoScanIntervalSeconds.toString()" (change)="setAutoScanInterval(+$any($event.target).value)">
                <option value="30">30 seconds</option>
                <option value="60">60 seconds</option>
              </select>
            </label>
            <button type="button" class="mini-btn" [disabled]="autoScanRunning || manualScanLoading" (click)="startAutomaticScan()">Start</button>
            <button *ngIf="autoScanRunning" type="button" class="mini-btn" (click)="stopAutomaticScan()">Stop</button>
            <span role="status">Status: {{ autoScanStatus }}</span>
            <span *ngIf="autoScanLastCompletedAt">Last completed: {{ autoScanLastCompletedAt }}</span>
            <span *ngIf="autoScanRunning && autoScanStatus === 'Waiting'">Next scan in: {{ autoScanCountdownSeconds }}s</span>
            <span *ngIf="autoScanRunning && autoScanStatus === 'Scanning'">
              Progress: {{ manualScanScanned }} / {{ manualScanTotal }} instruments · {{ manualScanPercent }}%
              <ng-container *ngIf="!manualScanTotalDiscovered"> · discovering total</ng-container>
            </span>
          </div>
          <div class="manual-scan-controls">
            <button type="button" class="mini-btn scan-button" [disabled]="manualScanLoading || autoScanRunning" (click)="runManualScan()">
              {{ manualScanLoading ? 'Scanning…' : 'Scan Market' }}
            </button>
            <label>Batch size <input type="number" min="1" max="25" step="1" [value]="manualScanBatchSize" [disabled]="manualScanLoading" (change)="manualScanBatchSize = +$any($event.target).value" /></label>
            <button *ngIf="manualScanLoading" type="button" class="mini-btn" [disabled]="manualScanStopping" (click)="stopManualScan()">{{ manualScanStopping ? 'STOPPING…' : 'STOP' }}</button>
            <span *ngIf="manualScanLoading" role="status">
              {{ manualScanStopping ? 'Stopping after the current batch…' : 'Scanning completed 1-minute candles…' }}
              {{ manualScanScanned }} / {{ manualScanTotal }} instruments · {{ manualScanPercent }}%
              <ng-container *ngIf="!manualScanTotalDiscovered"> of known markets · Discovering total</ng-container>
            </span>
          </div>
          <p *ngIf="manualScanTimestamp">Last scan: {{ manualScanTimestamp }}</p>
          <p *ngIf="manualScanResult">
            Instruments checked: {{ manualScanResult.instrumentsChecked }}
            ({{ manualScanResult.instrumentsDiscovered.spotUsdc }} Spot USDC,
            {{ manualScanResult.instrumentsDiscovered.usdUmXperp }} USD UM X-Perps) ·
            Signals: {{ manualSignalsForSelectedMarket.length }} (selected market) ·
            Skipped: {{ manualScanResult.skippedInstruments.length }} ·
            Errors: {{ manualScanResult.errors.length }}
          </p>
          <p *ngIf="manualScanError" class="error" role="alert">{{ manualScanError }}</p>
          <div *ngIf="manualScanResult?.errors?.length" class="manual-scan-issues">
            <p *ngFor="let issue of manualScanResult?.errors">{{ issue.instrument || issue.scope }}: {{ issue.message }}</p>
          </div>
          <details *ngIf="manualScanResult?.skippedInstruments?.length" class="manual-scan-issues">
            <summary>Skipped instruments and reasons</summary>
            <p *ngFor="let issue of manualScanResult?.skippedInstruments">{{ issue.instrument }}: {{ issue.reason }}</p>
          </details>
          <div *ngIf="manualSignalsForSelectedMarket.length" class="table-wrap" role="region" aria-label="Manual scan signals table" tabindex="0">
            <table aria-label="Manual OKX scan signals">
              <thead><tr>
                <th>Instrument</th><th>Market Type</th><th>Direction</th><th>Price Change %</th>
                <th>Volume Ratio</th><th>Turnover</th><th>Timestamp</th>
              </tr></thead>
              <tbody>
                <tr *ngFor="let signal of manualSignalsForSelectedMarket">
                  <td data-label="Instrument">{{ signal.instrument }}</td>
                  <td data-label="Market Type">{{ signal.marketType }}</td>
                  <td data-label="Direction">{{ signal.direction }}</td>
                  <td data-label="Price Change %">{{ formatNumber(signal.priceChangePercent, 3) }}</td>
                  <td data-label="Volume Ratio">{{ formatNumber(signal.volumeRatio, 3) }}×</td>
                  <td data-label="Turnover">{{ formatNumber(signal.turnover, 2) }} {{ signal.turnoverCurrency }}</td>
                  <td data-label="Timestamp">{{ signal.timestamp }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p *ngIf="manualScanResult && manualSignalsForSelectedMarket.length === 0 && !manualScanLoading">No momentum signals detected in the completed candles for {{ selectedMarketType }}.</p>
        </div>
      </details>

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
          <span class="event-ts" data-label="Timestamp">{{ formatTimestamp(event.timestamp) }}</span>
          <span class="event-type" data-label="Type">{{ eventIcon(event.type) }} {{ event.type }}<small *ngIf="event.source">{{ event.source }}</small></span>
          <span class="event-inst" data-label="Instrument">{{ event.instrument ?? '—' }}</span>
          <span class="event-msg" data-label="Message"><small *ngIf="event.marketType">{{ event.marketType }} · </small>{{ event.message }}</span>
        </div>
        <div *ngIf="activityEvents.length === 0" class="activity-empty">No activity yet.</div>
      </div>
        </div>
      </details>

      <details class="dashboard-panel" #alertsPanel [open]="alertsPanelOpen" (toggle)="savePanelState('alerts', alertsPanel.open)">
        <summary><h2>OKX {{ signalMode === 'PUMP_DUMP' ? 'Momentum Signals' : signalMode === 'SCALPING' ? 'Scalping Signals' : 'Combined Signals' }}</h2></summary>
        <div class="panel-content alerts-panel">

      <label>Mode
        <select class="mini-btn" aria-label="Signal mode" [value]="signalMode" (change)="setSignalMode($any($event.target).value)">
          <option value="PUMP_DUMP">Momentum Signals</option>
          <option value="SCALPING">Scalping Signals</option>
          <option value="COMBINED">Combined Signals</option>
        </select>
      </label>

      <ng-container *ngIf="signalMode === 'PUMP_DUMP'; else nonMomentumPanel">
      <p class="signal-disclaimer">Statuses indicate scanner lifecycle only, not guaranteed trade entries.</p>
      <label>Status
        <select class="mini-btn" aria-label="Momentum signal status" [value]="momentumStatusFilter" (change)="setMomentumStatusFilter($any($event.target).value)">
          <option value="ACTIVE">Active (WATCH + CONFIRMED)</option>
          <option value="WATCH">WATCH</option>
          <option value="CONFIRMED">CONFIRMED</option>
          <option value="EXPIRED">EXPIRED</option>
          <option value="ALL">All</option>
        </select>
      </label>
      <p *ngIf="signalsError" class="error">Failed to load OKX signals. Retrying…</p>

      <p *ngIf="!signalsError && pumpDumpAlerts.length === 0 && !activityError && activityCounters.wsStatus === 'CONNECTED' && activityCounters.receivedTrades > 0">No momentum signals detected — scanner receiving trades</p>
      <p *ngIf="!signalsError && pumpDumpAlerts.length === 0 && (activityError || activityCounters.wsStatus !== 'CONNECTED' || activityCounters.receivedTrades === 0)">No momentum signals detected. Scanner connection or trade feed not confirmed.</p>

      <div *ngIf="pumpDumpAlerts.length > 0" class="table-wrap" role="region" aria-label="Momentum signals table" tabindex="0">
        <table>
          <thead>
            <tr>
              <th>Source</th>
              <th>Timestamp</th>
              <th>Instrument</th>
              <th>Type</th>
              <th>Status</th>
              <th>Price Change %</th>
              <th>Volume Ratio</th>
              <th>Turnover</th>
              <th>Window (s)</th>
            </tr>
          </thead>
          <tbody>
            <tr *ngFor="let signal of pumpDumpAlerts">
              <td data-label="Source">{{ signal.source }}</td>
              <td data-label="Timestamp">{{ signal.timestampDisplay }}</td>
              <td data-label="Instrument">{{ signal.instrument }}</td>
              <td data-label="Type">{{ signal.type }}</td>
              <td data-label="Status"><span class="signal-status" [ngClass]="statusClass(signal.status)">{{ signal.status }}</span></td>
              <td data-label="Price Change %">{{ formatNumber(signal.priceChangePercent, 2) }}</td>
              <td data-label="Volume Ratio">{{ formatNumber(signal.volumeRatio, 2) }}</td>
              <td data-label="Turnover">{{ formatNumber(signal.turnover, 2) }}</td>
              <td data-label="Window (s)">{{ signal.windowSeconds ?? '—' }}</td>
            </tr>
          </tbody>
        </table>
      </div>
      </ng-container>

      <ng-template #nonMomentumPanel>
        <ng-container *ngIf="signalMode === 'SCALPING'; else combinedPanel">
          <p *ngIf="signalsLoading">Loading scalping signals…</p>
          <p *ngIf="signalsError" class="error">Failed to load OKX scalping signals. Retrying…</p>
          <p *ngIf="!signalsLoading && !signalsError && scalpingSignals.length === 0">No scalping signals available.</p>
          <div *ngIf="scalpingSignals.length > 0" class="table-wrap" role="region" aria-label="Scalping signals table" tabindex="0">
            <table>
              <thead><tr>
                <th>Timestamp</th><th>Instrument</th><th>Market</th><th>Direction</th><th>Score</th><th>Level</th>
                <th>Price Change %</th><th>Relative Volume</th><th>Delta (ratio)</th><th>CVD Direction</th>
                <th>Spread %</th><th>Coverage %</th><th>Turnover Estimate</th>
              </tr></thead>
              <tbody>
                <tr *ngFor="let signal of scalpingSignals">
                  <td data-label="Timestamp">{{ formatScalpingTimestamp(signal.timestamp) }}</td>
                  <td data-label="Instrument">{{ signal.instrument || 'NA' }}</td><td data-label="Market">{{ signal.marketType || 'NA' }}</td>
                  <td data-label="Direction">{{ signal.direction || 'NA' }}</td><td data-label="Score">{{ formatScalpingNumber(signal.score) }}</td>
                  <td data-label="Level">{{ signal.level || 'NA' }}</td><td data-label="Price Change %">{{ formatScalpingNumber(signal.priceChangePercent) }}</td>
                  <td data-label="Relative Volume">{{ formatScalpingNumber(signal.relativeVolume) }}</td><td data-label="Delta (ratio)">{{ formatScalpingNumber(signal.delta) }}</td>
                  <td data-label="CVD Direction">{{ signal.cvdDirection || 'NA' }}</td><td data-label="Spread %">{{ formatScalpingNumber(signal.spreadPercent) }}</td>
                  <td data-label="Coverage %">{{ formatScalpingNumber(signal.coveragePercent) }}</td>
                  <td data-label="Turnover Estimate">{{ signal.turnoverEstimated === true ? 'Estimated' : signal.turnoverEstimated === false ? 'Not estimated' : 'NA' }}</td>
                </tr>
              </tbody>
            </table>
          </div>
          <p *ngIf="hasEstimatedTurnover">Estimated turnover: turnover used for these signals is an estimate, not a directly measured value.</p>
        </ng-container>
      </ng-template>

      <ng-template #combinedPanel>
        <p *ngIf="signalsLoading">Loading combined signals…</p>
        <p *ngIf="signalsError" class="error">Failed to load OKX combined signals. Retrying…</p>
        <p *ngIf="!signalsLoading && !signalsError && combinedSignals.length === 0">No combined signals available.</p>
        <div *ngIf="combinedSignals.length > 0" class="table-wrap" role="region" aria-label="Combined signals table" tabindex="0">
          <table>
            <thead><tr>
              <th>Instrument</th><th>Market Type</th><th>Momentum Direction</th><th>Scalping Direction</th>
              <th>Scalping Score</th><th>Momentum Status</th><th>Timestamp</th><th>Agreement</th>
            </tr></thead>
            <tbody>
              <tr *ngFor="let signal of combinedSignals">
                <td data-label="Instrument">{{ signal.instrument }}</td>
                <td data-label="Market Type">{{ signal.marketType }}</td>
                <td data-label="Momentum Direction">{{ signal.momentumDirection ?? 'NA' }}</td>
                <td data-label="Scalping Direction">{{ signal.scalpingDirection ?? 'NA' }}</td>
                <td data-label="Scalping Score">{{ formatScalpingNumber(signal.scalpingScore) }}</td>
                <td data-label="Momentum Status">{{ signal.momentumStatus ?? 'NA' }}</td>
                <td data-label="Timestamp">{{ formatScalpingTimestamp(signal.timestamp) }}</td>
                <td data-label="Agreement"><span class="combined-agreement" [ngClass]="combinedAgreementClass(signal.agreement)">{{ signal.agreement }}</span></td>
              </tr>
            </tbody>
          </table>
        </div>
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

      .market-selector {
        margin-top: 0.8rem;
        display: inline-flex;
        align-items: center;
        gap: 0.55rem;
      }

      .dashboard-panel {
        margin-top: 1.5rem;
      }

      .manual-scanner-content {
        display: grid;
        gap: 0.65rem;
        min-height: 0;
        height: auto;
        resize: none;
      }

      .manual-scan-controls {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
      }

      .auto-scan-controls {
        display: flex;
        align-items: center;
        gap: 0.75rem;
        flex-wrap: wrap;
        padding: 0.75rem;
        border: 1px solid var(--app-border);
        border-radius: 8px;
        background: var(--app-surface-muted);
      }

      .scan-button {
        padding: 0.55rem 1.2rem;
        font-weight: 700;
      }

      .scan-button:disabled {
        cursor: wait;
        opacity: 0.65;
      }

      .manual-scan-issues {
        max-height: 10rem;
        overflow: auto;
        color: var(--app-muted);
        font-size: 0.85rem;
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

      .signal-disclaimer {
        margin-top: 0.6rem;
        color: var(--app-muted);
        font-size: 0.9rem;
      }

      .signal-status {
        font-weight: 700;
      }

      .signal-status-watch {
        color: #b48b00;
      }

      .signal-status-confirmed {
        color: #1d8f3a;
      }

      .signal-status-expired {
        color: #6b7280;
      }

      .combined-agreement {
        font-weight: 700;
      }

      .combined-agreement-agreement {
        color: #1d8f3a;
      }

      .combined-agreement-conflict {
        color: #b91c1c;
      }

      .combined-agreement-momentum-only,
      .combined-agreement-scalping-only {
        color: var(--app-muted);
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

      @media (max-width: 720px) {
        .card {
          padding: 1rem;
          min-width: 0;
          overflow-wrap: anywhere;
        }

        h1 { font-size: 1.75rem; }
        h2 { font-size: 1.2rem; }

        summary {
          min-height: 44px;
          align-content: center;
        }

        .panel-content {
          min-width: 0;
          height: auto;
          overflow: visible;
          resize: none;
        }

        .manual-scanner-content > * { min-width: 0; }

        .mini-btn,
        .manual-scan-controls input {
          box-sizing: border-box;
          min-height: 44px;
          font-size: 1rem;
        }

        .manual-scan-controls input {
          width: 5rem;
          max-width: 100%;
        }

        .auto-scan-controls label,
        .manual-scan-controls label,
        .alerts-panel > label {
          display: inline-flex;
          align-items: center;
          flex-wrap: wrap;
          gap: 0.5rem;
        }

        .auto-scan-controls [role='status'],
        .manual-scan-controls [role='status'] {
          flex-basis: 100%;
        }

        .activity-log {
          flex: none;
          height: 18rem;
          max-width: 100%;
        }

        .activity-row {
          grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);
          gap: 0.65rem;
          margin: 0.5rem;
          padding: 0.75rem;
          border: 1px solid var(--app-row-border);
          border-radius: 8px;
          background: var(--app-surface);
        }

        .event-ts,
        .event-msg { grid-column: 1 / -1; }
        .event-type small { display: block; }

        .activity-row > span {
          min-width: 0;
          overflow-wrap: anywhere;
        }

        .activity-row > span::before,
        td::before {
          content: attr(data-label);
          color: var(--app-muted);
          font-size: 0.8rem;
          font-weight: 600;
        }

        .activity-row > span::before {
          display: block;
          margin-bottom: 0.2rem;
        }

        .table-wrap {
          max-width: 100%;
          overflow: visible;
        }

        table, tbody, tr {
          display: block;
        }

        thead {
          position: absolute;
          width: 1px;
          height: 1px;
          padding: 0;
          margin: -1px;
          overflow: hidden;
          clip-path: inset(50%);
          white-space: nowrap;
        }

        tbody tr {
          margin-bottom: 0.75rem;
          padding: 0.5rem 0.75rem;
          border: 1px solid var(--app-border);
          border-radius: 8px;
          background: var(--app-surface);
        }

        td {
          display: grid;
          grid-template-columns: minmax(0, 2fr) minmax(0, 3fr);
          gap: 0.75rem;
          white-space: normal;
          overflow-wrap: anywhere;
        }

        td:last-child { border-bottom: 0; }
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
  liveActivityEvents: OkxActivityEvent[] = [];
  detectionConfig: OkxDetectionConfig | null = null;
  activityCounters: OkxActivityCounters = {
    wsStatus: 'DISCONNECTED',
    receivedTrades: 0,
    activeInstruments: 0,
    pumpAlerts: 0,
    dumpAlerts: 0,
  };
  activityError = false;
  manualScanBatchSize = 25;
  manualScanLoading = false;
  manualScanStopping = false;
  manualScanScanned = 0;
  manualScanTotal = 0;
  manualScanTotalDiscovered = false;
  manualScanTimestamp = '';
  manualScanError = '';
  manualScanResult: ManualOkxScanResult | null = null;
  autoScanIntervalSeconds: 30 | 60 = this.readAutoScanInterval();
  autoScanRunning = false;
  autoScanStatus = 'Stopped';
  autoScanLastCompletedAt = '';
  autoScanCountdownSeconds = 0;
  autoScrollPaused = false;
  manualScannerPanelOpen = this.readPanelState('manual-scanner');
  activityPanelOpen = this.readPanelState('activity');
  alertsPanelOpen = this.readPanelState('alerts');
  private signalsSubscription?: Subscription;
  private activitySubscription?: Subscription;
  private backendHealthRequest?: Subscription;
  private manualScanRequest?: Subscription;
  private manualScanRetryTimer?: ReturnType<typeof setTimeout>;
  private autoScanCountdownTimer?: ReturnType<typeof setTimeout>;
  private autoScanBackendRetryTimer?: ReturnType<typeof setTimeout>;
  private autoScanWaitResolve?: () => void;
  private manualScanCompletion?: (success: boolean) => void;
  private autoScanDeadline = 0;
  private autoScanWaitStartedAt = 0;
  private autoScanGeneration = 0;
  private autoScanBackendCheckInFlight = false;
  private autoScanAutoStartEnabled = true;
  private componentDestroyed = false;
  private readonly manualScanMaxRetries = 2;
  private readonly autoScanBackendRetryMs = 5000;
  private readonly signalModeSelection = new BehaviorSubject<SignalMode>('PUMP_DUMP');
  private readonly momentumStatusFilterSelection = new BehaviorSubject<MomentumSignalStatusFilter>('ACTIVE');
  private readonly manualScannerSignalsByMarket: Record<MarketType, ManualOkxSignal[]> = { SPOT: [], UM_XPERP: [] };
  private readonly manualSignalIdentitiesByMarket: Record<MarketType, Set<string>> = {
    SPOT: new Set<string>(),
    UM_XPERP: new Set<string>(),
  };

  get signalMode(): SignalMode { return this.signalModeSelection.value; }
  get momentumStatusFilter(): MomentumSignalStatusFilter { return this.momentumStatusFilterSelection.value; }
  get selectedMarketType(): MarketType { return this.marketSelection.marketType; }
  get manualSignalsForSelectedMarket(): ManualOkxSignal[] {
    const cached = this.manualScannerSignalsByMarket[this.selectedMarketType] ?? [];
    if (cached.length > 0 || !this.manualScanResult) return cached;
    return this.manualScanResult.signals.filter((signal) => signal.marketType === this.selectedMarketType);
  }
  get activityEvents(): OkxActivityEvent[] {
    return [...this.liveActivityEvents, ...this.manualSignalsForSelectedMarket.map((signal) => this.toManualActivityEvent(signal))];
  }
  get pumpDumpAlerts(): DashboardPumpDumpAlert[] {
    const live = this.signals.map((signal) => ({
      ...signal,
      source: 'Live Scanner' as const,
      timestampDisplay: this.formatTimestamp(signal.timestamp),
    }));
    const manual = this.manualSignalsForSelectedMarket.map((signal) => ({
      type: signal.direction,
      status: 'CONFIRMED' as const,
      instrument: signal.instrument,
      timestamp: Date.parse(signal.timestamp),
      timestampDisplay: signal.timestamp,
      turnover: signal.turnover,
      volumeRatio: signal.volumeRatio,
      priceChangePercent: signal.priceChangePercent,
      windowSeconds: undefined as number | undefined,
      marketType: signal.marketType,
      source: 'Manual Scanner' as const,
    }));
    return [...live, ...manual]
      .filter((signal) => this.matchesMomentumStatusFilter(signal.status, signal.source))
      .sort((a, b) => b.timestamp - a.timestamp);
  }
  get hasEstimatedTurnover(): boolean { return this.scalpingSignals.some((signal) => signal.turnoverEstimated === true); }
  get combinedSignals(): CombinedSignalRow[] {
    const momentumByKey = new Map<string, OkxSignal>();
    const scalpingByKey = new Map<string, ScalpingSignal>();

    for (const signal of this.signals) {
      const marketType = signal.marketType ?? this.selectedMarketType;
      if (marketType !== this.selectedMarketType) continue;
      momentumByKey.set(this.signalKey(marketType, signal.instrument), signal);
    }
    for (const signal of this.scalpingSignals) {
      if (signal.marketType !== this.selectedMarketType) continue;
      scalpingByKey.set(this.signalKey(signal.marketType, signal.instrument), signal);
    }

    const keys = new Set<string>([...momentumByKey.keys(), ...scalpingByKey.keys()]);
    const rows: CombinedSignalRow[] = [];
    for (const key of keys) {
      const momentum = momentumByKey.get(key);
      const scalping = scalpingByKey.get(key);
      rows.push({
        instrument: momentum?.instrument ?? scalping?.instrument ?? 'NA',
        marketType: momentum?.marketType ?? scalping?.marketType ?? this.selectedMarketType,
        momentumDirection: momentum?.type ?? null,
        scalpingDirection: scalping?.direction ?? null,
        scalpingScore: Number.isFinite(scalping?.score) ? scalping!.score : null,
        momentumStatus: momentum?.status ?? null,
        timestamp: this.selectCombinedTimestamp(momentum?.timestamp, scalping?.timestamp),
        agreement: this.resolveCombinedAgreement(momentum, scalping),
      });
    }

    return rows.sort((a, b) => {
      const aTimestamp = typeof a.timestamp === 'number' && Number.isFinite(a.timestamp) ? a.timestamp : -Infinity;
      const bTimestamp = typeof b.timestamp === 'number' && Number.isFinite(b.timestamp) ? b.timestamp : -Infinity;
      return bTimestamp - aTimestamp;
    });
  }
  get manualScanPercent(): number {
    return this.manualScanTotal > 0 ? Math.floor((this.manualScanScanned / this.manualScanTotal) * 100) : 0;
  }

  onMarketChange(value: string): void {
    if (value === 'SPOT' || value === 'UM_XPERP') this.marketSelection.setMarketType(value);
  }

  setSignalMode(mode: string): void {
    if ((mode === 'PUMP_DUMP' || mode === 'SCALPING' || mode === 'COMBINED') && mode !== this.signalMode) this.signalModeSelection.next(mode);
  }

  setMomentumStatusFilter(filter: string): void {
    if (filter !== 'ACTIVE' && filter !== 'WATCH' && filter !== 'CONFIRMED' && filter !== 'EXPIRED' && filter !== 'ALL') return;
    this.momentumStatusFilterSelection.next(filter);
  }

  constructor(private readonly http: HttpClient, private readonly changeDetector: ChangeDetectorRef, private readonly marketSelection: MarketSelectionService) {}

  ngOnInit(): void {
    this.startAutomaticScan();

    this.signalsSubscription = combineLatest([this.marketSelection.marketType$, this.signalModeSelection, this.momentumStatusFilterSelection])
      .pipe(switchMap(([marketType, mode, momentumStatusFilter]) => {
        this.signals = [];
        this.scalpingSignals = [];
        this.signalsError = false;
        this.signalsLoading = mode === 'SCALPING' || mode === 'COMBINED';
        this.changeDetector.markForCheck();
        let momentumParams = new HttpParams().set('marketType', marketType);
        if (mode === 'PUMP_DUMP') {
          const status = momentumStatusFilter === 'ACTIVE' ? undefined : momentumStatusFilter;
          if (status) momentumParams = momentumParams.set('status', status);
        }
        if (mode === 'COMBINED') momentumParams = momentumParams.set('status', 'ALL');
        const scalpingParams = new HttpParams().set('marketType', marketType);
        return interval(2000).pipe(
          startWith(0),
          switchMap(() => {
            if (mode === 'COMBINED') {
              return combineLatest([
                this.http.get<ApiEnvelope<OkxSignal[]>>('/api/okx/signals', { params: momentumParams }),
                this.http.get<ApiEnvelope<ScalpingSignal[]>>('/api/okx/scalping-signals', { params: scalpingParams }),
              ]).pipe(
                map(([momentumResponse, scalpingResponse]) => ({ response: { momentumResponse, scalpingResponse }, mode, marketType })),
                catchError(() => {
                  this.signalsError = true;
                  this.signalsLoading = false;
                  this.scalpingSignals = [];
                  this.signals = [];
                  this.changeDetector.markForCheck();
                  return EMPTY;
                }),
              );
            }

            return this.http.get<ApiEnvelope<OkxSignal[] | ScalpingSignal[]>>(mode === 'SCALPING' ? '/api/okx/scalping-signals' : '/api/okx/signals', {
              params: mode === 'SCALPING' ? scalpingParams : momentumParams,
            }).pipe(
              map((response) => ({ response, mode, marketType })),
              catchError(() => {
              this.signalsError = true;
              this.signalsLoading = false;
              if (mode === 'PUMP_DUMP') this.signals = [];
              else {
                this.scalpingSignals = [];
              }
              this.changeDetector.markForCheck();
              return EMPTY;
              }),
            );
          }),
        );
      }))
      .subscribe(({ response, mode, marketType }) => {
        if (mode === 'COMBINED') {
          const envelope = response as { momentumResponse?: unknown; scalpingResponse?: unknown };
          const momentumPayload = this.unwrapData<OkxSignal[] | ApiEnvelope<OkxSignal[]>>(envelope.momentumResponse);
          const scalpingPayload = this.unwrapData<ScalpingSignal[] | ApiEnvelope<ScalpingSignal[]>>(envelope.scalpingResponse);
          const momentumList = Array.isArray(momentumPayload) ? momentumPayload : Array.isArray(momentumPayload?.data) ? momentumPayload.data : [];
          const scalpingList = Array.isArray(scalpingPayload) ? scalpingPayload : Array.isArray(scalpingPayload?.data) ? scalpingPayload.data : [];
          this.signals = (momentumList as OkxSignal[])
            .filter((signal) => signal.marketType === marketType)
            .map((signal) => ({
              ...signal,
              status: signal.status ?? 'CONFIRMED',
              expiresAt: Number.isFinite(signal.expiresAt) ? signal.expiresAt : signal.timestamp + 60_000,
            }));
          this.scalpingSignals = (scalpingList as ScalpingSignal[]).filter((signal) => signal.marketType === marketType);
        } else {
          const payload = this.unwrapData<(OkxSignal | ScalpingSignal)[] | ApiEnvelope<(OkxSignal | ScalpingSignal)[]>>(response);
          const list = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : [];
          if (mode === 'SCALPING') this.scalpingSignals = (list as ScalpingSignal[]).filter((signal) => signal.marketType === marketType);
          else this.signals = (list as OkxSignal[])
            .filter((signal) => signal.marketType === marketType)
            .map((signal) => ({
              ...signal,
              status: signal.status ?? 'CONFIRMED',
              expiresAt: Number.isFinite(signal.expiresAt) ? signal.expiresAt : signal.timestamp + 60_000,
            }));
        }
        this.signalsError = false;
        this.signalsLoading = false;
        this.changeDetector.markForCheck();
      });

    this.activitySubscription = this.marketSelection.marketType$
      .pipe(switchMap((marketType) => {
        this.liveActivityEvents = [];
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
        this.liveActivityEvents = Array.isArray(data?.events) ? data.events : [];
        this.activityCounters = data?.counters ?? this.activityCounters;
        this.detectionConfig = data?.detection ?? null;
        this.activityError = false;
        this.changeDetector.markForCheck();
        this.scrollActivityToBottom();
      });
  }

  ngOnDestroy(): void {
    this.componentDestroyed = true;
    this.autoScanRunning = false;
    this.autoScanGeneration++;
    this.clearAutoScanWait();
    const completion = this.manualScanCompletion;
    this.manualScanCompletion = undefined;
    completion?.(false);
    this.signalsSubscription?.unsubscribe();
    this.activitySubscription?.unsubscribe();
    this.backendHealthRequest?.unsubscribe();
    this.manualScanRequest?.unsubscribe();
    if (this.manualScanRetryTimer !== undefined) clearTimeout(this.manualScanRetryTimer);
    if (this.autoScanBackendRetryTimer !== undefined) clearTimeout(this.autoScanBackendRetryTimer);
    this.manualScanLoading = false;
  }

  @HostListener('window:pagehide')
  onPageHide(): void {
    this.stopAutomaticScan();
  }

  runManualScan(onComplete?: (success: boolean) => void): void {
    if (this.manualScanLoading || (this.autoScanRunning && !onComplete)) return;
    this.manualScanCompletion = onComplete;
    if (!Number.isSafeInteger(this.manualScanBatchSize) || this.manualScanBatchSize < 1 || this.manualScanBatchSize > 25) {
      this.manualScanError = 'Manual OKX scan failed: Invalid batch size.';
      this.finishManualScan(false);
      return;
    }
    this.manualScanLoading = true;
    this.manualScanStopping = false;
    this.manualScanError = '';
    this.manualScanScanned = 0;
    this.manualScanTotal = 0;
    this.manualScanTotalDiscovered = false;
    const result: ManualOkxScanResult = {
      scanTimestamp: '', instrumentsDiscovered: { spotUsdc: 0, usdUmXperp: 0 }, instrumentsChecked: 0,
      signals: [], skippedInstruments: [], errors: [],
    };
    const totals: Partial<Record<'SPOT' | 'UM_XPERP', number>> = {};
    const versions: Partial<Record<'SPOT' | 'UM_XPERP', string>> = {};
    const limit = this.manualScanBatchSize;

    const requestBatch = (marketType: 'SPOT' | 'UM_XPERP', offset: number, retries: number): void => {
      let response: ManualOkxScanResponse | undefined;
      const request = new Subscription();
      this.manualScanRequest = request;
      request.add(this.http.post<ManualOkxScanResponse>('/api/manualOkxScan', { marketType, offset, limit }, { timeout: 50_000 }).subscribe({
        next: (batch) => { response = batch; },
        complete: () => {
          this.manualScanRequest = undefined;
          if (this.manualScanStopping) return this.finishManualScan(false);
          if (!this.validManualBatch(response, marketType, offset, limit, totals[marketType], versions[marketType])) {
            this.manualScanError = 'Manual OKX scan failed: Invalid batch response or pagination.';
            return this.finishManualScan(false);
          }
          const batch = response!;
          totals[marketType] = batch.totalInstruments;
          versions[marketType] = batch.universeVersion;
          result.scanTimestamp = batch.scanTimestamp;
          result.instrumentsDiscovered.spotUsdc = totals.SPOT ?? 0;
          result.instrumentsDiscovered.usdUmXperp = totals.UM_XPERP ?? 0;
          result.instrumentsChecked += batch.scannedInstruments;
          result.signals.push(...batch.signals);
          result.skippedInstruments.push(...batch.skippedInstruments);
          result.errors.push(...batch.errors);
          this.manualScanScanned = result.instrumentsChecked;
          this.manualScanTotal = (totals.SPOT ?? 0) + (totals.UM_XPERP ?? 0);
          this.manualScanTotalDiscovered = totals.UM_XPERP !== undefined;
          this.changeDetector.markForCheck();
          if (batch.nextOffset !== null) return requestBatch(marketType, batch.nextOffset, 0);
          if (marketType === 'SPOT') return requestBatch('UM_XPERP', 0, 0);
          result.signals.sort((a, b) => Math.abs(b.priceChangePercent) - Math.abs(a.priceChangePercent));
          this.manualScanResult = result;
          this.manualScanTimestamp = result.scanTimestamp;
          this.integrateManualScannerSignals(result.signals);
          this.finishManualScan(true);
        },
        error: (error: unknown) => {
          this.manualScanRequest = undefined;
          if (this.manualScanStopping) return this.finishManualScan(false);
          if (retries < this.manualScanMaxRetries) {
            this.manualScanRetryTimer = setTimeout(() => {
              this.manualScanRetryTimer = undefined;
              requestBatch(marketType, offset, retries + 1);
            }, Math.min(1000 * 2 ** retries, 4000));
          } else {
            this.manualScanError = this.manualScanErrorMessage(error);
            this.finishManualScan(false);
          }
          this.changeDetector.markForCheck();
        },
      }));
    };
    requestBatch('SPOT', 0, 0);
  }

  stopManualScan(): void {
    if (!this.manualScanLoading || this.manualScanStopping) return;
    this.manualScanStopping = true;
    if (this.manualScanRetryTimer !== undefined) {
      clearTimeout(this.manualScanRetryTimer);
      this.manualScanRetryTimer = undefined;
      this.finishManualScan(false);
    }
    this.changeDetector.markForCheck();
  }

  private finishManualScan(success = false): void {
    this.manualScanLoading = false;
    this.manualScanStopping = false;
    const completion = this.manualScanCompletion;
    this.manualScanCompletion = undefined;
    completion?.(success);
    this.changeDetector.markForCheck();
  }

  setAutoScanInterval(seconds: number): void {
    if (seconds !== 30 && seconds !== 60) return;
    this.autoScanIntervalSeconds = seconds;
    this.saveAutoScanInterval(seconds);
    if (this.autoScanRunning && this.autoScanStatus === 'Waiting') {
      this.autoScanDeadline = this.autoScanWaitStartedAt + seconds * 1000;
    }
  }

  startAutomaticScan(): void {
    if (this.autoScanRunning || this.manualScanLoading || this.componentDestroyed || this.autoScanBackendCheckInFlight) return;
    this.autoScanAutoStartEnabled = true;
    this.clearAutoScanBackendRetry();
    this.autoScanStatus = 'Checking backend';
    this.autoScanCountdownSeconds = 0;
    this.changeDetector.markForCheck();
    this.autoScanBackendCheckInFlight = true;
    this.backendHealthRequest?.unsubscribe();
    this.backendHealthRequest = this.http.get<{ status: string }>('/api/health', { timeout: 5000 }).subscribe({
      next: (response) => {
        this.autoScanBackendCheckInFlight = false;
        const available = response.status === 'ok';
        this.backendStatus = available ? 'OK' : response.status;
        if (!available) {
          this.handleAutoScanBackendUnavailable();
          this.changeDetector.markForCheck();
          return;
        }
        this.beginAutomaticScanLoop();
      },
      error: () => {
        this.autoScanBackendCheckInFlight = false;
        this.backendStatus = 'ERROR';
        this.handleAutoScanBackendUnavailable();
        this.changeDetector.markForCheck();
      },
    });
  }

  private beginAutomaticScanLoop(): void {
    if (this.autoScanRunning || this.manualScanLoading || this.componentDestroyed) return;
    this.autoScanRunning = true;
    this.autoScanStatus = 'Scanning';
    this.autoScanCountdownSeconds = 0;
    const generation = ++this.autoScanGeneration;
    this.changeDetector.markForCheck();
    void this.runAutomaticScanLoop(generation);
  }

  stopAutomaticScan(): void {
    this.autoScanAutoStartEnabled = false;
    this.autoScanBackendCheckInFlight = false;
    this.backendHealthRequest?.unsubscribe();
    this.backendHealthRequest = undefined;
    this.clearAutoScanBackendRetry();
    if (!this.autoScanRunning) {
      this.autoScanStatus = 'Stopped';
      this.autoScanCountdownSeconds = 0;
      this.changeDetector.markForCheck();
      return;
    }
    this.autoScanRunning = false;
    this.autoScanGeneration++;
    this.clearAutoScanWait();
    if (this.manualScanLoading) {
      this.manualScanStopping = true;
      this.manualScanRequest?.unsubscribe();
      this.manualScanRequest = undefined;
      if (this.manualScanRetryTimer !== undefined) {
        clearTimeout(this.manualScanRetryTimer);
        this.manualScanRetryTimer = undefined;
      }
      this.finishManualScan(false);
    }
    this.autoScanStatus = 'Stopped';
    this.autoScanCountdownSeconds = 0;
    this.changeDetector.markForCheck();
  }

  private handleAutoScanBackendUnavailable(): void {
    if (!this.autoScanAutoStartEnabled || this.componentDestroyed || this.autoScanRunning) {
      this.autoScanStatus = 'Stopped';
      return;
    }
    this.autoScanStatus = 'Backend unavailable';
    this.scheduleAutoScanBackendRetry();
  }

  private scheduleAutoScanBackendRetry(): void {
    if (this.autoScanBackendRetryTimer !== undefined || !this.autoScanAutoStartEnabled || this.componentDestroyed || this.autoScanRunning) return;
    this.autoScanBackendRetryTimer = setTimeout(() => {
      this.autoScanBackendRetryTimer = undefined;
      if (!this.autoScanAutoStartEnabled || this.componentDestroyed || this.autoScanRunning || this.autoScanBackendCheckInFlight) return;
      this.startAutomaticScan();
    }, this.autoScanBackendRetryMs);
  }

  private clearAutoScanBackendRetry(): void {
    if (this.autoScanBackendRetryTimer !== undefined) clearTimeout(this.autoScanBackendRetryTimer);
    this.autoScanBackendRetryTimer = undefined;
  }

  private async runAutomaticScanLoop(generation: number): Promise<void> {
    while (this.autoScanRunning && generation === this.autoScanGeneration) {
      this.autoScanStatus = 'Scanning';
      this.changeDetector.markForCheck();
      const succeeded = await new Promise<boolean>((resolve) => {
        this.runManualScan(resolve);
        if (!this.manualScanLoading && this.manualScanCompletion !== resolve) resolve(false);
      });
      if (!this.autoScanRunning || generation !== this.autoScanGeneration) break;
      if (succeeded) this.autoScanLastCompletedAt = this.manualScanTimestamp;
      this.autoScanStatus = 'Waiting';
      this.autoScanWaitStartedAt = Date.now();
      this.autoScanDeadline = this.autoScanWaitStartedAt + this.autoScanIntervalSeconds * 1000;
      this.changeDetector.markForCheck();
      await this.waitForAutoScanDeadline(generation);
    }
    if (!this.componentDestroyed && generation === this.autoScanGeneration && !this.autoScanRunning) {
      this.autoScanStatus = 'Stopped';
      this.changeDetector.markForCheck();
    }
  }

  private waitForAutoScanDeadline(generation: number): Promise<void> {
    return new Promise((resolve) => {
      this.autoScanWaitResolve = resolve;
      const tick = (): void => {
        if (!this.autoScanRunning || generation !== this.autoScanGeneration || this.componentDestroyed) {
          this.clearAutoScanWait();
          return;
        }
        const remainingMs = this.autoScanDeadline - Date.now();
        this.autoScanCountdownSeconds = Math.max(0, Math.ceil(remainingMs / 1000));
        this.changeDetector.markForCheck();
        if (remainingMs <= 0) {
          this.clearAutoScanWait();
          return;
        }
        this.autoScanCountdownTimer = setTimeout(tick, Math.min(1000, remainingMs));
      };
      tick();
    });
  }

  private clearAutoScanWait(): void {
    if (this.autoScanCountdownTimer !== undefined) clearTimeout(this.autoScanCountdownTimer);
    this.autoScanCountdownTimer = undefined;
    const resolve = this.autoScanWaitResolve;
    this.autoScanWaitResolve = undefined;
    resolve?.();
  }

  private integrateManualScannerSignals(signals: ManualOkxSignal[]): void {
    for (const signal of signals) {
      const market = signal.marketType;
      const candleTimestamp = this.normalizeCandleTimestamp(signal.timestamp);
      const identity = `${signal.instrument.trim().toUpperCase()}|${signal.direction}|${candleTimestamp}`;
      const identities = this.manualSignalIdentitiesByMarket[market];
      if (identities.has(identity)) continue;
      identities.add(identity);
      this.manualScannerSignalsByMarket[market].push({ ...signal, timestamp: candleTimestamp });
    }
    this.changeDetector.markForCheck();
  }

  private normalizeCandleTimestamp(timestamp: string): string {
    const parsed = Date.parse(timestamp);
    return Number.isFinite(parsed) ? new Date(parsed).toISOString() : timestamp.trim();
  }

  private toManualActivityEvent(signal: ManualOkxSignal): OkxActivityEvent {
    const sign = signal.priceChangePercent > 0 ? '+' : '';
    const turnover = this.formatNumber(signal.turnover, 2);
    return {
      timestamp: Date.parse(signal.timestamp),
      type: 'SIGNAL',
      instrument: signal.instrument,
      source: 'Manual Scanner',
      marketType: signal.marketType,
      message: `${signal.direction} · ${sign}${this.formatNumber(signal.priceChangePercent, 3)}% · volume ${this.formatNumber(signal.volumeRatio, 3)}× · turnover ${turnover} ${signal.turnoverCurrency}`,
    };
  }

  private validManualBatch(batch: ManualOkxScanResponse | undefined, marketType: 'SPOT' | 'UM_XPERP', offset: number, limit: number, previousTotal: number | undefined, previousVersion: string | undefined): boolean {
    if (!batch || typeof batch !== 'object' || typeof batch.scanTimestamp !== 'string' || !batch.scanTimestamp.trim() ||
        batch.marketType !== marketType || batch.offset !== offset || batch.batchComplete !== true ||
        typeof batch.universeVersion !== 'string' || !batch.universeVersion ||
        (previousVersion !== undefined && batch.universeVersion !== previousVersion) ||
        !Number.isSafeInteger(batch.totalInstruments) || batch.totalInstruments < 0 ||
        !Number.isSafeInteger(batch.scannedInstruments) || batch.scannedInstruments < 0 || batch.scannedInstruments > limit ||
        (previousTotal !== undefined && batch.totalInstruments !== previousTotal) ||
        offset + batch.scannedInstruments > batch.totalInstruments ||
        !Array.isArray(batch.signals) || !Array.isArray(batch.skippedInstruments) || !Array.isArray(batch.errors)) return false;
    if (!batch.signals.every((signal) => signal && typeof signal.instrument === 'string' && signal.marketType === marketType &&
      (signal.direction === 'PUMP' || signal.direction === 'DUMP') && Number.isFinite(signal.priceChangePercent) &&
      Number.isFinite(signal.volumeRatio) && Number.isFinite(signal.turnover) &&
      (signal.turnoverCurrency === 'USDC' || signal.turnoverCurrency === 'USD') && typeof signal.timestamp === 'string') ||
      !batch.skippedInstruments.every((item) => item && typeof item.instrument === 'string' && typeof item.reason === 'string') ||
      !batch.errors.every((item) => item && typeof item.scope === 'string' && typeof item.message === 'string' &&
        (item.instrument === undefined || typeof item.instrument === 'string'))) return false;
    const end = offset + batch.scannedInstruments;
    return batch.nextOffset === null
      ? batch.batchComplete && end === batch.totalInstruments
      : Number.isSafeInteger(batch.nextOffset) && batch.nextOffset === end && end > offset && end < batch.totalInstruments;
  }

  private manualScanErrorMessage(error: unknown): string {
    if (error && typeof error === 'object' && 'error' in error) {
      const body = (error as { error?: unknown }).error;
      if (body && typeof body === 'object' && 'errors' in body) {
        const errors = (body as { errors?: unknown }).errors;
        const item = Array.isArray(errors) ? errors.find((entry) => entry && typeof entry.message === 'string' && entry.message) : undefined;
        if (item) return `Manual OKX scan failed: ${item.message}`;
      }
    }
    return 'Manual OKX scan failed. Check connectivity and try again.';
  }

  toggleAutoScroll(): void {
    this.autoScrollPaused = !this.autoScrollPaused;
  }

  savePanelState(panel: 'manual-scanner' | 'activity' | 'alerts', open: boolean): void {
    if (panel === 'manual-scanner') this.manualScannerPanelOpen = open;
    else if (panel === 'activity') this.activityPanelOpen = open;
    else this.alertsPanelOpen = open;
    try {
      localStorage.setItem(`okx-dashboard-${panel}-open`, String(open));
    } catch {
      // The panel remains usable when browser storage is unavailable.
    }
  }

  private readPanelState(panel: 'manual-scanner' | 'activity' | 'alerts'): boolean {
    try {
      return localStorage.getItem(`okx-dashboard-${panel}-open`) !== 'false';
    } catch {
      return true;
    }
  }

  private readAutoScanInterval(): 30 | 60 {
    try {
      const saved = localStorage.getItem('okx-dashboard-auto-scan-interval');
      if (saved === '60') return 60;
      if (saved === '30' || saved === null) return 30;
      localStorage.setItem('okx-dashboard-auto-scan-interval', '30');
      return 30;
    } catch {
      return 30;
    }
  }

  private saveAutoScanInterval(seconds: 30 | 60): void {
    try {
      localStorage.setItem('okx-dashboard-auto-scan-interval', String(seconds));
    } catch {
      // Automatic scanner still works even if browser storage is unavailable.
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

  statusClass(status: DashboardPumpDumpAlert['status']): string {
    if (status === 'WATCH') return 'signal-status-watch';
    if (status === 'CONFIRMED') return 'signal-status-confirmed';
    return 'signal-status-expired';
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

  combinedAgreementClass(agreement: CombinedAgreement): string {
    if (agreement === 'AGREEMENT') return 'combined-agreement-agreement';
    if (agreement === 'CONFLICT') return 'combined-agreement-conflict';
    if (agreement === 'MOMENTUM ONLY') return 'combined-agreement-momentum-only';
    return 'combined-agreement-scalping-only';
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

  private matchesMomentumStatusFilter(status: DashboardPumpDumpAlert['status'], source: DashboardPumpDumpAlert['source']): boolean {
    if (this.momentumStatusFilter === 'ALL') return true;
    if (this.momentumStatusFilter === 'ACTIVE') return status === 'WATCH' || status === 'CONFIRMED';
    if (source === 'Manual Scanner' && this.momentumStatusFilter === 'EXPIRED') return false;
    return status === this.momentumStatusFilter;
  }

  private signalKey(marketType: MarketType, instrument: string): string {
    return `${marketType}|${instrument.trim().toUpperCase()}`;
  }

  private resolveCombinedAgreement(momentum?: OkxSignal, scalping?: ScalpingSignal): CombinedAgreement {
    if (!momentum) return 'SCALPING ONLY';
    if (!scalping) return 'MOMENTUM ONLY';
    if (momentum.status === 'EXPIRED') return 'SCALPING ONLY';
    if (momentum.type === 'PUMP' && (scalping.direction === 'LONG' || scalping.direction === 'BUY')) return 'AGREEMENT';
    if (momentum.type === 'DUMP' && scalping.direction === 'SHORT') return 'AGREEMENT';
    if (momentum.type === 'PUMP' && scalping.direction === 'SHORT') return 'CONFLICT';
    if (momentum.type === 'DUMP' && (scalping.direction === 'LONG' || scalping.direction === 'BUY')) return 'CONFLICT';
    return 'CONFLICT';
  }

  private selectCombinedTimestamp(momentumTimestamp?: number, scalpingTimestamp?: number): number | null {
    const momentumValid = typeof momentumTimestamp === 'number' && Number.isFinite(momentumTimestamp);
    const scalpingValid = typeof scalpingTimestamp === 'number' && Number.isFinite(scalpingTimestamp);
    if (momentumValid && scalpingValid) return Math.max(momentumTimestamp, scalpingTimestamp);
    if (momentumValid) return momentumTimestamp;
    if (scalpingValid) return scalpingTimestamp;
    return null;
  }
}
