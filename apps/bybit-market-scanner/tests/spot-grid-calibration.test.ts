import { mkdtemp, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  buildCalibrationReport,
  computeStatusHorizonStats,
  evaluateHorizon,
  loadReplayDataset,
  runCalibrationReplay,
  type ReplayDataset,
  type ReplayObservation
} from '../src/modules/spot-grid/calibration/index.js';
import type { Candle } from '../src/modules/spot-grid/domain/index.js';

const M15 = 15 * 60_000;
const M5 = 5 * 60_000;
const START = 1_800_000_000_000;

function c(timestamp: number, close: number, low = 100, high = 110): Candle {
  return { timestamp, open: close, high, low, close, volume: 1, turnover: close, isClosed: true };
}

function buildDataset(): ReplayDataset {
  const candles15m: Candle[] = [];
  for (let i = 0; i < 80; i += 1) {
    const ts = START + i * M15;
    if (i < 72) candles15m.push(c(ts, i % 2 === 0 ? 102 : 108, 100, 110));
    else if (i < 76) candles15m.push(c(ts, 105, 100, 110));
    else candles15m.push(c(ts, 98, 97, 110));
  }

  const candles5m: Candle[] = [];
  for (let i = 0; i < 80; i += 1) {
    const baseTs = START + i * M15;
    const close = i < 76 ? 105 : 98;
    candles5m.push(c(baseTs, close, close === 98 ? 97 : 100, 110));
    candles5m.push(c(baseTs + M5, close, close === 98 ? 97 : 100, 110));
    candles5m.push(c(baseTs + 2 * M5, close, close === 98 ? 97 : 100, 110));
  }

  return {
    exchange: 'OKX',
    quoteCoin: 'USDC',
    sourcePath: '/tmp/synthetic',
    symbols: [{ symbol: 'TEST-USDC', candles15m, candles5m }]
  };
}

describe('spot-grid calibration replay', () => {
  it('loads manifest format dataset without fabricating candles', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'spot-grid-calibration-'));
    const manifestPath = path.join(dir, 'dataset.json');
    const manifest = {
      formatVersion: 'spot-grid-calibration-v1',
      exchange: 'OKX',
      quoteCoin: 'USDC',
      instruments: [
        {
          symbol: 'TEST-USDC',
          candles15m: [
            [START, 100, 101, 99, 100, 1, 100, 1],
            [START + M15, 101, 102, 100, 101, 1, 101, 1]
          ],
          candles5m: [
            [START, 100, 101, 99, 100, 1, 100, 1],
            [START + M5, 100, 101, 99, 100, 1, 100, 1],
            [START + 2 * M5, 100, 101, 99, 100, 1, 100, 1]
          ]
        }
      ]
    };

    await writeFile(manifestPath, JSON.stringify(manifest), 'utf8');
    const loaded = await loadReplayDataset(manifestPath);

    expect(loaded).not.toBeNull();
    expect(loaded?.exchange).toBe('OKX');
    expect(loaded?.quoteCoin).toBe('USDC');
    expect(loaded?.symbols).toHaveLength(1);
    expect(loaded?.symbols[0]?.candles15m).toHaveLength(2);
    expect(loaded?.symbols[0]?.candles5m).toHaveLength(3);
  });

  it('evaluates fixed horizon outcomes from frozen range boundaries', () => {
    const future = [
      c(START + M15, 105, 101, 109),
      c(START + 2 * M15, 105, 99, 109),
      c(START + 3 * M15, 105, 101, 111),
      c(START + 4 * M15, 104, 100, 108)
    ];
    const out = evaluateHorizon(105, 100, 110, future, 1);

    expect(out.completeWindow).toBe(true);
    expect(out.expectedCandles15m).toBe(4);
    expect(out.observedCandles15m).toBe(4);
    expect(out.downsideBreach).toBe(true);
    expect(out.upsideBreakout).toBe(true);
    expect(out.boundaryInteractions).toBeGreaterThan(0);
    expect(out.timeInsideRangePercent).toBeGreaterThan(0);
    expect(out.continuation).toBe(false);
  });

  it('replays chronologically with no look-ahead into earlier assessments', () => {
    const base = buildDataset();
    const augmented: ReplayDataset = {
      ...base,
      symbols: [
        {
          ...base.symbols[0]!,
          candles15m: [
            ...base.symbols[0]!.candles15m,
            c(START + 80 * M15, 50, 40, 120)
          ]
        }
      ]
    };

    const baseObs = runCalibrationReplay(base, { minHistoryCandles15m: 60, fees: { buyRate: 0.001, sellRate: 0.001 }, order: { gridCount: 10, quotePerGrid: 20, minQuote: 1, minBase: 0.001 } });
    const augObs = runCalibrationReplay(augmented, { minHistoryCandles15m: 60, fees: { buyRate: 0.001, sellRate: 0.001 }, order: { gridCount: 10, quotePerGrid: 20, minQuote: 1, minBase: 0.001 } });

    const firstBase = baseObs[0]!;
    const firstAug = augObs[0]!;

    expect(firstAug.assessmentTimeMs).toBe(firstBase.assessmentTimeMs);
    expect(firstAug.rangeLow).toBe(firstBase.rangeLow);
    expect(firstAug.rangeHigh).toBe(firstBase.rangeHigh);
    expect(firstAug.status).toBe(firstBase.status);
  });

  it('computes confusion-style statistics and segmentation report', () => {
    const dataset = buildDataset();
    const observations = runCalibrationReplay(dataset, {
      minHistoryCandles15m: 60,
      fees: { buyRate: 0.001, sellRate: 0.001 },
      order: { gridCount: 10, quotePerGrid: 20, minQuote: 1, minBase: 0.001 }
    });

    expect(observations.length).toBeGreaterThan(0);
    expect(observations.some((o) => o.status === 'READY_TO_LAUNCH')).toBe(true);
    expect(observations.some((o) => o.status === 'DOWNSIDE_RISK')).toBe(true);

    const stats = computeStatusHorizonStats(observations, [1, 4, 12, 24]);
    const ready1h = stats.find((s) => s.status === 'READY_TO_LAUNCH' && s.horizonHours === 1);
    const wait1h = stats.find((s) => s.status === 'WAIT_RANGE' && s.horizonHours === 1);

    expect(ready1h).toBeDefined();
    expect(wait1h).toBeDefined();
    expect(ready1h!.sampleSize).toBeGreaterThan(0);

    const report = buildCalibrationReport(dataset, observations, [1, 4, 12, 24]);
    expect(report.datasetCoverage.instruments).toBe(1);
    expect(report.evaluatedSignals).toBe(observations.length);
    expect(report.statsByStatusHorizon.length).toBe(16);
    expect(Object.keys(report.segmentation.byWidthCategory).length).toBeGreaterThan(0);
    expect(report.limitations.length).toBeGreaterThan(0);
  });

  it('supports deterministic stats from handcrafted observations', () => {
    const mk = (
      status: ReplayObservation['status'],
      continuation: boolean,
      downside: boolean,
      upside: boolean
    ): ReplayObservation => ({
      symbol: 'X-USDC',
      assessmentTimestamp: new Date(START).toISOString(),
      assessmentTimeMs: START,
      status,
      stability: 'STABLE',
      widthCategory: 'PREFERRED',
      positionZone: 'LOW',
      price: 100,
      rangeHigh: 110,
      rangeLow: 100,
      rangeWidthPercent: 10,
      rangePositionPercent: 10,
      reasons: [],
      horizons: {
        '1h': {
          horizonHours: 1,
          completeWindow: true,
          expectedCandles15m: 4,
          observedCandles15m: 4,
          timeInsideRangeMs: 4 * M15,
          timeInsideRangePercent: 100,
          downsideBreach: downside,
          upsideBreakout: upside,
          boundaryInteractions: 0,
          maxAdverseMovePercent: 0,
          maxFavorableMovePercent: 0,
          continuation
        }
      }
    });

    const observations: ReplayObservation[] = [
      mk('READY_TO_LAUNCH', true, false, false),
      mk('READY_TO_LAUNCH', false, true, false),
      mk('WAIT_RANGE', true, false, false),
      mk('WAIT_RANGE', false, true, false)
    ];

    const stats = computeStatusHorizonStats(observations, [1]);
    const ready = stats.find((s) => s.status === 'READY_TO_LAUNCH' && s.horizonHours === 1)!;
    const wait = stats.find((s) => s.status === 'WAIT_RANGE' && s.horizonHours === 1)!;

    expect(ready.falseReadyRate).toBe(50);
    expect(ready.missedOpportunityRate).toBeNull();
    expect(wait.missedOpportunityRate).toBe(50);
  });
});
