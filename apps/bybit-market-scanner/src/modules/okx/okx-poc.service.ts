import { OkxClient } from './okx.client.js';
import { OkxPublicWs } from './okx.public-ws.js';
import type { OkxTrade } from './okx.types.js';
import { VolumeExplosionDetector } from '../volume-explosion/volume-explosion.detector.js';
import { logger } from '../../shared/utils/logger.js';
import type { TelegramNotifier } from '../monitoring/telegram.notifier.js';

function readNumberEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) ? parsed : fallback;
}

export interface OkxDetectedSignal {
  type: 'PUMP' | 'DUMP';
  instrument: string;
  timestamp: number;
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
  instrument?: string;
  message: string;
}

export interface OkxActivitySnapshot {
  events: OkxActivityEvent[];
  detection: {
    windowSeconds: number;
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

export class OkxPocService {
  private readonly client = new OkxClient();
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
    windowsMs: [this.detection.windowSeconds * 1_000],
    baselineSamples: this.detection.baselineSamples,
    minRatio: this.detection.minVolumeRatio,
    minPriceChangePercent: this.detection.minPriceChangePercent,
    minTurnover: this.detection.minTurnover,
    minTradeCount: this.detection.minTradeCount,
    signalCooldownMs: this.detection.cooldownMs,
    inactiveEvictionMs: Math.max(180_000, Math.floor(readNumberEnv('OKX_POC_INACTIVE_EVICTION_MS', 900_000)))
  });
  private readonly signals: OkxDetectedSignal[] = [];
  private readonly activityEvents: OkxActivityEvent[] = [];
  private readonly lastNotifiedAt = new Map<string, number>();
  private readonly lastFilterMessageAt = new Map<string, number>();
  private readonly tradedInstruments = new Set<string>();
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

  constructor(private readonly notifier?: TelegramNotifier) {}

  private readonly ws = new OkxPublicWs((channel, data) => {
    if (channel !== 'trades') return;
    for (const raw of data) {
      const trade = raw as OkxTrade;
      this.tradedInstruments.add(trade.instId);
      this.receivedTrades += 1;
      this.tradeFlowWindowCount += 1;
      const signals = this.detector.addTrade(trade);
      if (signals.length === 0) {
        this.detectorNoSignalTrades += 1;
        this.filterWindowCount += 1;
        this.emitAggregateFlowEvents();
        this.logDiagnostics();
        continue;
      }

      this.detectorEmittedSignals += signals.length;

      for (const signal of signals) {
        const detected: OkxDetectedSignal = {
          type: signal.direction,
          instrument: signal.instId,
          timestamp: signal.detectedAt,
          price: Number(trade.px),
          turnover: signal.turnover,
          averageTurnover: signal.averageTurnover,
          volumeRatio: signal.volumeRatio,
          tradeCount: signal.tradeCount,
          priceChangePercent: signal.priceChangePercent,
          windowSeconds: signal.windowSeconds
        };

        if (detected.type === 'PUMP') this.pumpAlerts += 1;
        else this.dumpAlerts += 1;

        this.signals.push(detected);
        if (this.signals.length > 100) {
          this.signals.splice(0, this.signals.length - 100);
        }

        this.pushActivity({
          timestamp: detected.timestamp,
          type: 'SIGNAL',
          instrument: detected.instrument,
          message: `${detected.type} ${detected.instrument} Δ=${detected.priceChangePercent.toFixed(2)}% ratio=${detected.volumeRatio.toFixed(2)} turnover=${detected.turnover.toFixed(2)}`
        });

        const dedupeKey = `${detected.instrument}:${detected.type}`;
        const nowTs = Date.now();
        const lastTs = this.lastNotifiedAt.get(dedupeKey) ?? 0;
        if (nowTs - lastTs >= 60_000) {
          this.lastNotifiedAt.set(dedupeKey, nowTs);
          void this.notifier?.notifyOkxSignal(detected).catch((error) => {
            logger.error('OKX telegram notify failed', {
              instrument: detected.instrument,
              type: detected.type,
              error: error instanceof Error ? error.message : String(error)
            });
          });
        }

        logger.info('OKX pump/dump alert', { ...detected });
      }

      this.emitAggregateFlowEvents();
      this.logDiagnostics();
    }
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

  async start(): Promise<void> {
    const instruments = await this.client.getWatchedInstruments();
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

  getSignals(): OkxDetectedSignal[] {
    return [...this.signals].reverse();
  }

  getActivity(): OkxActivitySnapshot {
    return {
      events: [...this.activityEvents],
      detection: { ...this.detection },
      counters: {
        wsStatus: this.wsStatus,
        receivedTrades: this.receivedTrades,
        activeInstruments: this.tradedInstruments.size,
        pumpAlerts: this.pumpAlerts,
        dumpAlerts: this.dumpAlerts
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
      bufferedSignals: this.signals.length
    });

    this.pushActivity({
      timestamp: now,
      type: 'ANALYSIS',
      message: `processed=${this.receivedTrades} emitted=${this.detectorEmittedSignals} buffered=${this.signals.length}`
    });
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
