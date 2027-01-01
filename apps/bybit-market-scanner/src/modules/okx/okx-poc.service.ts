import { OkxClient } from './okx.client.js';
import { OkxPublicWs } from './okx.public-ws.js';
import type { OkxTrade } from './okx.types.js';
import { VolumeExplosionDetector } from '../volume-explosion/volume-explosion.detector.js';
import { logger } from '../../shared/utils/logger.js';
import type { TelegramNotifier } from '../monitoring/telegram.notifier.js';
import { ScalpingDetector, type ScalpingSignal } from '../scalping/scalping.detector.js';
import { loadScalpingOptions, loadScalpingTelegramConfig } from '../scalping/scalping.config.js';
import type { OkxTicker } from './okx-market.types.js';
import type { ScalpingOptions } from '../scalping/scalping.detector.js';

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface OkxDetectedSignal {
  marketType: 'SPOT' | 'UM_XPERP';
  type: 'PUMP' | 'DUMP';
  status: 'WATCH' | 'CONFIRMED' | 'EXPIRED';
  instrument: string;
  timestamp: number;
  expiresAt: number;
  price: number;
  turnover: number;
  averageTurnover: number;
  volumeRatio: number;
  tradeCount: number;
  priceChangePercent: number;
  windowSeconds: number;
}

export type OkxActivityEventType = 'SYSTEM' | 'TRADE_FLOW' | 'ANALYSIS' | 'FILTER' | 'SIGNAL';

export interface OkxActivityEvent {
  timestamp: number;
  type: OkxActivityEventType;
  marketType?: 'SPOT' | 'UM_XPERP';
  instrument?: string;
  message: string;
}

export interface OkxActivitySnapshot {
  events: OkxActivityEvent[];
  detection: {
    windowSeconds: number;
    windowsSeconds: number[];
    minPriceChangePercent: number;
    minVolumeRatio: number;
    minTurnover: number;
    minTradeCount: number;
    baselineSamples: number;
    cooldownMs: number;
  };
  counters: {
    wsStatus: 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR';
    receivedTrades: number;
    activeInstruments: number;
      pumpAlerts: number;
      dumpAlerts: number;
  };
}

export class OkxSignalService {
  private readonly client = new OkxClient();
  private readonly scalping: ScalpingDetector;
  private readonly scalpingSignals = new Map<string, ScalpingSignal>();
  private readonly scalpingNotificationState = new Map<string, { timestamp: number; level: number }>();
  private readonly scalpingTelegram = loadScalpingTelegramConfig();
  private readonly instrumentMarkets = new Map<string, 'SPOT' | 'UM_XPERP'>();
  private readonly detection = {
    windowSeconds: 5,
    baselineSamples: Math.max(20, Math.floor(readNumberEnv('OKX_POC_BASELINE_SAMPLES', 20))),
    minVolumeRatio: Math.max(1, readNumberEnv('OKX_POC_MIN_VOLUME_RATIO', 1.5)),
    minPriceChangePercent: Math.max(0.01, readNumberEnv('OKX_POC_MIN_PRICE_CHANGE_PERCENT', 0.5)),
    minTurnover: Math.max(0, readNumberEnv('OKX_POC_MIN_TURNOVER', 500)),
    minTradeCount: Math.max(1, Math.floor(readNumberEnv('OKX_POC_MIN_TRADE_COUNT', 5))),
    cooldownMs: Math.max(1_000, Math.floor(readNumberEnv('OKX_POC_SIGNAL_COOLDOWN_MS', 60_000)))
  };
  private readonly detector = new VolumeExplosionDetector({
    windowsMs: [5_000, 15_000, 60_000],
    baselineSamples: this.detection.baselineSamples,
    minRatio: this.detection.minVolumeRatio,
    minPriceChangePercent: this.detection.minPriceChangePercent,
    minTurnover: this.detection.minTurnover,
    minTradeCount: this.detection.minTradeCount,
    signalCooldownMs: this.detection.cooldownMs,
    inactiveEvictionMs: Math.max(180_000, Math.floor(readNumberEnv('OKX_POC_INACTIVE_EVICTION_MS', 900_000)))
  });
  private readonly signals = new Map<string, OkxDetectedSignal>();
  private readonly expiredSignals: OkxDetectedSignal[] = [];
  private readonly lastDetectedAtByKey = new Map<string, number>();
  private readonly activityEvents: OkxActivityEvent[] = [];
  private readonly notificationState = new Map<string, 'pending' | 'sent'>();
  private readonly lastFilterMessageAt = new Map<string, number>();
  private readonly tradedInstruments = new Set<string>();
  private readonly tradedInstrumentsByMarket: Record<'SPOT' | 'UM_XPERP', Set<string>> = {
    SPOT: new Set(),
    UM_XPERP: new Set()
  };
  private readonly receivedTradesByMarket: Record<'SPOT' | 'UM_XPERP', number> = { SPOT: 0, UM_XPERP: 0 };
  private readonly pumpAlertsByMarket: Record<'SPOT' | 'UM_XPERP', number> = { SPOT: 0, UM_XPERP: 0 };
  private readonly dumpAlertsByMarket: Record<'SPOT' | 'UM_XPERP', number> = { SPOT: 0, UM_XPERP: 0 };
  private receivedTrades = 0;
  private detectorEmittedSignals = 0;
  private detectorNoSignalTrades = 0;
  private lastDiagnosticsAt = 0;
  private tradeFlowWindowCount = 0;
  private filterWindowCount = 0;
  private lastTradeFlowEventAt = 0;
  private wsStatus: 'CONNECTING' | 'CONNECTED' | 'DISCONNECTED' | 'ERROR' = 'DISCONNECTED';
  private pumpAlerts = 0;
  private dumpAlerts = 0;

  private readonly signalTtlMs = Math.max(this.detection.cooldownMs, this.detection.windowSeconds * 1_000);

  constructor(private readonly notifier?: TelegramNotifier, scalpingOptions: ScalpingOptions = loadScalpingOptions()) {
    this.scalping = new ScalpingDetector(scalpingOptions);
  }

  private readonly ws = new OkxPublicWs((channel, data) => {
    if (channel === 'tickers') {
      for (const raw of data) {
        const ticker = raw as OkxTicker;
        const marketType = this.instrumentMarkets.get(ticker.instId);
        if (marketType) this.scalping.updateTicker(marketType, ticker);
      }
      return;
    }
    if (channel !== 'trades') return;
    for (const raw of data) this.processTrade(raw as OkxTrade);
  }, (event) => {
    if (event.type === 'connected') this.wsStatus = 'CONNECTED';
    else if (event.type === 'error') this.wsStatus = 'ERROR';
    else if (event.type === 'subscriptions_prepared') this.wsStatus = 'CONNECTING';
    else this.wsStatus = 'DISCONNECTED';

    this.pushActivity({
      timestamp: Date.now(),
      type: 'SYSTEM',
      message: event.message
    });
  });

  processTrade(trade: OkxTrade): OkxDetectedSignal[] {
      this.expireStaleSignals();
      const marketType = trade.marketType ?? 'SPOT';
      this.promoteWatchSignals(marketType, trade.instId, Number(trade.ts), Number(trade.px));
      for (const signal of this.scalping.addTrade({ ...trade, marketType })) this.recordScalpingSignal(signal);
      this.tradedInstruments.add(trade.instId);
      this.tradedInstrumentsByMarket[marketType].add(trade.instId);
      this.receivedTrades += 1;
      this.receivedTradesByMarket[marketType] += 1;
      this.tradeFlowWindowCount += 1;
      const signals = this.detector.addTrade({ ...trade, marketType });
      if (signals.length === 0) {
        this.detectorNoSignalTrades += 1;
        this.filterWindowCount += 1;
        this.emitAggregateFlowEvents();
        this.logDiagnostics();
        return [];
      }

      this.detectorEmittedSignals += signals.length;
      const now = Number(trade.ts);
      const lifecycleSignals: OkxDetectedSignal[] = [];
      const latestDetectionsByKey = new Map<string, number>();

      for (const signal of signals) {
        if (signal.marketType !== marketType) continue;
        const oppositeKey = `${signal.marketType}:${signal.instId}:${signal.direction === 'PUMP' ? 'DUMP' : 'PUMP'}`;
        const opposite = this.signals.get(oppositeKey);
        if (opposite && opposite.status !== 'EXPIRED') {
          this.expireSignal(opposite);
          this.signals.delete(oppositeKey);
        }

        const key = `${signal.marketType}:${signal.instId}:${signal.direction}`;
        const previousDetectedAt = this.lastDetectedAtByKey.get(key);
        const confirmed = previousDetectedAt !== undefined && signal.detectedAt > previousDetectedAt;

        const detected: OkxDetectedSignal = {
          marketType: signal.marketType,
          type: signal.direction,
          status: confirmed ? 'CONFIRMED' : 'WATCH',
          instrument: signal.instId,
          timestamp: signal.detectedAt,
          expiresAt: signal.detectedAt + this.signalTtlMs,
          price: signal.price,
          turnover: signal.turnover,
          averageTurnover: signal.averageTurnover,
          volumeRatio: signal.volumeRatio,
          tradeCount: signal.tradeCount,
          priceChangePercent: signal.priceChangePercent,
          windowSeconds: signal.windowSeconds
        };
        latestDetectionsByKey.set(key, Math.max(latestDetectionsByKey.get(key) ?? 0, signal.detectedAt));

        if (detected.type === 'PUMP') {
          this.pumpAlerts += 1;
          this.pumpAlertsByMarket[detected.marketType] += 1;
        } else {
          this.dumpAlerts += 1;
          this.dumpAlertsByMarket[detected.marketType] += 1;
        }

        this.signals.set(key, detected);
        lifecycleSignals.push(detected);

        this.pushActivity({
          timestamp: detected.timestamp,
          type: 'SIGNAL',
          marketType: detected.marketType,
          instrument: detected.instrument,
          message: `${detected.status} ${detected.type} ${detected.instrument} Δ=${detected.priceChangePercent.toFixed(2)}% ratio=${detected.volumeRatio.toFixed(2)} turnover=${detected.turnover.toFixed(2)}`
        });

        void this.notifySignal(detected);

        logger.info('OKX pump/dump alert', { ...detected });
      }

      for (const [key, detectedAt] of latestDetectionsByKey.entries()) {
        this.lastDetectedAtByKey.set(key, detectedAt);
      }

      this.emitAggregateFlowEvents();
      this.logDiagnostics();
      this.expireStaleSignals(Number.isFinite(now) ? now : Date.now());
      return lifecycleSignals;
  }

  async start(): Promise<void> {
    const instruments = await this.client.getWatchedInstruments();
    this.instrumentMarkets.clear();
    for (const instrument of instruments) {
      this.instrumentMarkets.set(instrument.instId, instrument.ruleType === 'xperp' ? 'UM_XPERP' : 'SPOT');
    }
    this.wsStatus = 'CONNECTING';
    this.pushActivity({
      timestamp: Date.now(),
      type: 'SYSTEM',
      message: `Starting OKX POC with ${instruments.length} instruments`
    });
    logger.info('OKX EEA watched instruments loaded', {
      total: instruments.length,
      spot: instruments.filter((item) => item.instType === 'SPOT').length,
      xperp: instruments.filter((item) => item.ruleType === 'xperp').length
    });
    this.ws.connect(instruments);
  }

  stop(): void {
    this.wsStatus = 'DISCONNECTED';
    this.pushActivity({
      timestamp: Date.now(),
      type: 'SYSTEM',
      message: 'OKX POC stopped'
    });
    this.ws.close();
  }

  getSignals(marketType?: 'SPOT' | 'UM_XPERP', status?: 'WATCH' | 'CONFIRMED' | 'EXPIRED' | 'ALL'): OkxDetectedSignal[] {
    this.expireStaleSignals();
    const active = [...this.signals.values()]
      .filter((signal) => !marketType || signal.marketType === marketType)
      .sort((a, b) => b.timestamp - a.timestamp);

    if (status === 'WATCH' || status === 'CONFIRMED') {
      return active.filter((signal) => signal.status === status);
    }

    if (status === 'EXPIRED') {
      return this.expiredSignals
        .filter((signal) => !marketType || signal.marketType === marketType)
        .sort((a, b) => b.timestamp - a.timestamp);
    }

    if (status === 'ALL') {
      return [...active, ...this.expiredSignals.filter((signal) => !marketType || signal.marketType === marketType)]
        .sort((a, b) => b.timestamp - a.timestamp);
    }

    return active;
  }

  getScalpingSignals(marketType: 'SPOT' | 'UM_XPERP'): ScalpingSignal[] {
    return [...this.scalpingSignals.values()]
      .filter((signal) => signal.marketType === marketType)
      .sort((a, b) => b.timestamp - a.timestamp);
  }

  private recordScalpingSignal(signal: ScalpingSignal): void {
    const key = `${signal.marketType}:${signal.instrument}:${signal.direction}`;
    this.scalpingSignals.delete(key);
    this.scalpingSignals.set(key, signal);
    if (this.scalpingSignals.size > 200) this.scalpingSignals.delete(this.scalpingSignals.keys().next().value!);

    const levels = { NONE: 0, WATCH: 1, SETUP: 2, CONFIRMED: 3 } as const;
    const level = levels[signal.level];
    if (!this.notifier || typeof this.notifier.notifyScalpingSignal !== 'function' || level < levels[this.scalpingTelegram.minLevel]) return;
    const previous = this.scalpingNotificationState.get(key);
    if (previous && signal.timestamp - previous.timestamp < this.scalpingTelegram.cooldownMs && level <= previous.level) return;
    this.scalpingNotificationState.delete(key);
    this.scalpingNotificationState.set(key, { timestamp: signal.timestamp, level });
    if (this.scalpingNotificationState.size > 2_000) this.scalpingNotificationState.delete(this.scalpingNotificationState.keys().next().value!);
    void this.notifier.notifyScalpingSignal(signal).catch((error: unknown) => {
      logger.error('OKX scalping telegram notify failed', { error: error instanceof Error ? error.message : String(error) });
    });
  }

  getActivity(): OkxActivitySnapshot {
    return {
      events: [...this.activityEvents],
      detection: { ...this.detection, windowsSeconds: [5, 15, 60] },
      counters: {
        wsStatus: this.wsStatus,
        receivedTrades: this.receivedTrades,
        activeInstruments: this.tradedInstruments.size,
        pumpAlerts: this.pumpAlerts,
        dumpAlerts: this.dumpAlerts
      }
    };
  }

  getActivityForMarket(marketType: 'SPOT' | 'UM_XPERP'): OkxActivitySnapshot {
    const snapshot = this.getActivity();
    return {
      ...snapshot,
      events: snapshot.events.filter((event) => event.marketType === marketType),
      counters: {
        ...snapshot.counters,
        receivedTrades: this.receivedTradesByMarket[marketType],
        activeInstruments: this.tradedInstrumentsByMarket[marketType].size,
        pumpAlerts: this.pumpAlertsByMarket[marketType],
        dumpAlerts: this.dumpAlertsByMarket[marketType]
      }
    };
  }

  private logDiagnostics(): void {
    const now = Date.now();
    if (now - this.lastDiagnosticsAt < 15_000) return;
    this.lastDiagnosticsAt = now;
    logger.info('OKX detector diagnostics', {
      receivedTrades: this.receivedTrades,
      detectorEmittedSignals: this.detectorEmittedSignals,
      detectorNoSignalTrades: this.detectorNoSignalTrades,
      bufferedSignals: this.signals.size
    });

    this.pushActivity({
      timestamp: now,
      type: 'ANALYSIS',
      message: `processed=${this.receivedTrades} emitted=${this.detectorEmittedSignals} buffered=${this.signals.size}`
    });
  }

  private expireSignal(signal: OkxDetectedSignal): void {
    if (signal.status === 'EXPIRED') return;
    const expired: OkxDetectedSignal = {
      ...signal,
      status: 'EXPIRED'
    };
    this.expiredSignals.push(expired);
    if (this.expiredSignals.length > 100) {
      this.expiredSignals.splice(0, this.expiredSignals.length - 100);
    }
  }

  private expireStaleSignals(referenceTimestamp = Date.now()): void {
    for (const [key, signal] of this.signals.entries()) {
      if (referenceTimestamp <= signal.expiresAt) continue;
      this.expireSignal(signal);
      this.signals.delete(key);
    }
  }

  private promoteWatchSignals(marketType: 'SPOT' | 'UM_XPERP', instrument: string, timestamp: number, price: number): void {
    if (!Number.isFinite(timestamp) || !Number.isFinite(price) || price <= 0) return;
    for (const [key, signal] of this.signals.entries()) {
      if (signal.marketType !== marketType || signal.instrument !== instrument || signal.status !== 'WATCH') continue;
      if (timestamp <= signal.timestamp || timestamp > signal.expiresAt) continue;
      const directionStillValid = signal.type === 'PUMP' ? price >= signal.price : price <= signal.price;
      if (!directionStillValid) continue;
      this.signals.set(key, {
        ...signal,
        status: 'CONFIRMED',
        timestamp,
        price,
        expiresAt: timestamp + this.signalTtlMs
      });
    }
  }

  private async notifySignal(signal: OkxDetectedSignal, attempt = 0): Promise<void> {
    if (!this.notifier) return;
    const key = `${signal.marketType}:${signal.instrument}:${signal.type}:${signal.windowSeconds}:${signal.timestamp}`;
    if (attempt === 0) {
      if (this.notificationState.has(key)) return;
      this.notificationState.set(key, 'pending');
    }
    try {
      await this.notifier.notifyOkxSignal(signal);
      this.notificationState.set(key, 'sent');
      if (this.notificationState.size > 2_000) {
        const oldest = this.notificationState.keys().next().value;
        if (oldest) this.notificationState.delete(oldest);
      }
    } catch (error) {
      logger.error('OKX telegram notify failed', {
        marketType: signal.marketType,
        instrument: signal.instrument,
        type: signal.type,
        attempt: attempt + 1,
        error: error instanceof Error ? error.message : String(error)
      });
      if (attempt < 2) {
        const timer = setTimeout(() => void this.notifySignal(signal, attempt + 1), 1_000 * 2 ** attempt);
        timer.unref?.();
      } else {
        this.notificationState.delete(key);
      }
    }
  }

  private emitAggregateFlowEvents(): void {
    const now = Date.now();
    if (now - this.lastTradeFlowEventAt < 5_000) return;
    this.lastTradeFlowEventAt = now;

    if (this.tradeFlowWindowCount > 0) {
      this.pushActivity({
        timestamp: now,
        type: 'TRADE_FLOW',
        message: `received ${this.tradeFlowWindowCount} trades in last 5s`
      });
      this.tradeFlowWindowCount = 0;
    }

    if (this.filterWindowCount > 0) {
      const key = 'warmup_or_threshold';
      const lastAt = this.lastFilterMessageAt.get(key) ?? 0;
      if (now - lastAt >= 15_000) {
        this.lastFilterMessageAt.set(key, now);
        this.pushActivity({
          timestamp: now,
          type: 'FILTER',
          message: `${this.filterWindowCount} trades produced no signal (warm-up/threshold)`
        });
      }
      this.filterWindowCount = 0;
    }
  }

  private pushActivity(event: OkxActivityEvent): void {
    this.activityEvents.push(event);
    if (this.activityEvents.length > 200) {
      this.activityEvents.splice(0, this.activityEvents.length - 200);
    }
  }
}

/** @deprecated Retained as an import alias for existing integrations. */
export { OkxSignalService as OkxPocService };
