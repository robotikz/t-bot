import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { analyzeOpportunity, type AnalyzeInput, type Candle, type Opportunity } from '../domain/index.js';

const M15 = 15 * 60_000;
const M5 = 5 * 60_000;

export type HorizonHours = 1 | 4 | 12 | 24;
export const DEFAULT_HORIZONS: readonly HorizonHours[] = [1, 4, 12, 24] as const;

export interface ReplayDatasetSymbol {
  symbol: string;
  candles15m: Candle[];
  candles5m: Candle[];
}

export interface ReplayDataset {
  exchange: 'OKX';
  quoteCoin: 'USDC';
  symbols: ReplayDatasetSymbol[];
  sourcePath: string;
}

export interface ReplayInputOptions {
  minHistoryCandles15m?: number;
  fees?: AnalyzeInput['fees'];
  order?: AnalyzeInput['order'];
  horizons?: readonly HorizonHours[];
}

export interface HorizonOutcome {
  horizonHours: HorizonHours;
  completeWindow: boolean;
  expectedCandles15m: number;
  observedCandles15m: number;
  timeInsideRangeMs: number;
  timeInsideRangePercent: number;
  downsideBreach: boolean;
  upsideBreakout: boolean;
  boundaryInteractions: number;
  maxAdverseMovePercent: number;
  maxFavorableMovePercent: number;
  continuation: boolean;
}

export interface ReplayObservation {
  symbol: string;
  assessmentTimestamp: string;
  assessmentTimeMs: number;
  status: Opportunity['status'];
  stability: NonNullable<Opportunity['range']>['stability'] | null;
  widthCategory: NonNullable<Opportunity['range']>['category'] | null;
  positionZone: NonNullable<Opportunity['range']>['zone'] | null;
  price: number;
  rangeHigh: number | null;
  rangeLow: number | null;
  rangeWidthPercent: number | null;
  rangePositionPercent: number | null;
  reasons: string[];
  horizons: Record<string, HorizonOutcome>;
}

export interface StatusHorizonStats {
  status: 'READY_TO_LAUNCH' | 'DOWNSIDE_RISK' | 'UP_BREAKOUT' | 'WAIT_RANGE';
  horizonHours: HorizonHours;
  sampleSize: number;
  measurableSampleSize: number;
  successfulContinuations: number;
  downsideBreaches: number;
  upsideBreakouts: number;
  falseReadyRate: number | null;
  missedOpportunityRate: number | null;
}

export interface CalibrationReport {
  generatedAt: string;
  datasetCoverage: {
    sourcePath: string;
    exchange: 'OKX';
    quoteCoin: 'USDC';
    instruments: number;
    instrumentSymbols: string[];
    perInstrument: Array<{ symbol: string; candles15m: number; candles5m: number; start: string | null; end: string | null }>;
  };
  evaluatedSignals: number;
  observations: ReplayObservation[];
  statsByStatusHorizon: StatusHorizonStats[];
  segmentation: {
    byWidthCategory: Record<string, Record<string, { sampleSize: number; continuations: number; downsideBreaches: number; upsideBreakouts: number }>>;
    byStability: Record<string, Record<string, { sampleSize: number; continuations: number; downsideBreaches: number; upsideBreakouts: number }>>;
    byPositionZone: Record<string, Record<string, { sampleSize: number; continuations: number; downsideBreaches: number; upsideBreakouts: number }>>;
  };
  limitations: string[];
}

type RowTuple = [number, number, number, number, number, number?, number?, number?];

function parseNumber(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : Number.NaN;
  return Number.isFinite(n) ? n : Number.NaN;
}

function tupleToCandle(row: RowTuple): Candle | null {
  const timestamp = parseNumber(row[0]);
  const open = parseNumber(row[1]);
  const high = parseNumber(row[2]);
  const low = parseNumber(row[3]);
  const close = parseNumber(row[4]);
  const volume = Number.isFinite(parseNumber(row[5])) ? parseNumber(row[5]) : 0;
  const turnover = Number.isFinite(parseNumber(row[6])) ? parseNumber(row[6]) : 0;
  const isClosed = row[7] === undefined ? true : parseNumber(row[7]) === 1;
  if (
    ![timestamp, open, high, low, close, volume, turnover].every(Number.isFinite) ||
    timestamp < 0 ||
    low <= 0 ||
    high < low
  ) {
    return null;
  }
  return { timestamp, open, high, low, close, volume: Math.max(0, volume), turnover: Math.max(0, turnover), isClosed };
}

function objectToCandle(row: Record<string, unknown>): Candle | null {
  const timestamp = parseNumber(row.timestamp ?? row.ts ?? row.openTime);
  const open = parseNumber(row.open);
  const high = parseNumber(row.high);
  const low = parseNumber(row.low);
  const close = parseNumber(row.close);
  const volume = Number.isFinite(parseNumber(row.volume)) ? parseNumber(row.volume) : 0;
  const turnover = Number.isFinite(parseNumber(row.turnover)) ? parseNumber(row.turnover) : 0;
  const isClosed = row.isClosed === undefined ? true : Boolean(row.isClosed);
  if (
    ![timestamp, open, high, low, close, volume, turnover].every(Number.isFinite) ||
    timestamp < 0 ||
    low <= 0 ||
    high < low
  ) {
    return null;
  }
  return { timestamp, open, high, low, close, volume: Math.max(0, volume), turnover: Math.max(0, turnover), isClosed };
}

function normalizeCandles(raw: unknown): Candle[] {
  if (!Array.isArray(raw)) return [];
  const normalized: Candle[] = [];
  for (const row of raw) {
    const candle =
      Array.isArray(row) && row.length >= 5
        ? tupleToCandle(row as RowTuple)
        : row && typeof row === 'object'
          ? objectToCandle(row as Record<string, unknown>)
          : null;
    if (candle) normalized.push(candle);
  }
  normalized.sort((a, b) => a.timestamp - b.timestamp);
  return normalized;
}

function dedupeAndFilterCompleted(candles: Candle[], intervalMs: number): Candle[] {
  const map = new Map<number, Candle>();
  for (const c of candles) {
    if (!c.isClosed || c.timestamp % intervalMs !== 0) continue;
    if (!map.has(c.timestamp)) map.set(c.timestamp, c);
  }
  return [...map.values()].sort((a, b) => a.timestamp - b.timestamp);
}

async function loadSingleFile(filePath: string): Promise<{ symbol: string; timeframe: '15m' | '5m'; candles: Candle[] } | null> {
  const text = await readFile(filePath, 'utf8');
  const json = JSON.parse(text) as Record<string, unknown>;
  if (!json || typeof json !== 'object') return null;

  const symbol = typeof json.symbol === 'string' ? json.symbol.toUpperCase() : null;
  const timeframe = typeof json.timeframe === 'string' ? json.timeframe : null;
  const source = typeof json.source === 'string' ? json.source : '';
  const category = typeof json.category === 'string' ? json.category : '';
  const quoteOk = symbol ? symbol.endsWith('USDC') || symbol.endsWith('-USDC') : false;
  const sourceOk = source.toLowerCase().includes('okx');
  const categoryOk = category.toLowerCase() === 'spot' || category === '';

  if (!symbol || !quoteOk || !sourceOk || !categoryOk) return null;
  if (timeframe !== '15m' && timeframe !== '5m') return null;

  const rawCandles = normalizeCandles(json.candles);
  return { symbol, timeframe, candles: rawCandles };
}

async function loadManifest(filePath: string): Promise<ReplayDataset | null> {
  const text = await readFile(filePath, 'utf8');
  const json = JSON.parse(text) as Record<string, unknown>;
  if (!json || typeof json !== 'object') return null;

  if (json.formatVersion !== 'spot-grid-calibration-v1') return null;
  if (json.exchange !== 'OKX' || json.quoteCoin !== 'USDC') return null;
  if (!Array.isArray(json.instruments)) return null;

  const symbols: ReplayDatasetSymbol[] = [];
  for (const item of json.instruments as Array<Record<string, unknown>>) {
    if (!item || typeof item !== 'object') continue;
    const symbol = typeof item.symbol === 'string' ? item.symbol.toUpperCase() : null;
    if (!symbol) continue;
    const candles15m = dedupeAndFilterCompleted(normalizeCandles(item.candles15m), M15);
    const candles5m = dedupeAndFilterCompleted(normalizeCandles(item.candles5m), M5);
    if (candles15m.length === 0 || candles5m.length === 0) continue;
    symbols.push({ symbol, candles15m, candles5m });
  }

  return { exchange: 'OKX', quoteCoin: 'USDC', symbols, sourcePath: filePath };
}

export async function loadReplayDataset(inputPath: string): Promise<ReplayDataset | null> {
  const manifest = await loadManifest(inputPath).catch(() => null);
  if (manifest) return manifest;

  const dir = path.dirname(inputPath);
  const maybeDir = inputPath.endsWith('.json') ? dir : inputPath;
  const fs = await import('node:fs/promises');
  const entries = await fs.readdir(maybeDir).catch(() => [] as string[]);
  if (entries.length === 0) return null;

  const groups = new Map<string, { candles15m: Candle[]; candles5m: Candle[] }>();
  for (const entry of entries) {
    if (!entry.endsWith('.json')) continue;
    const full = path.join(maybeDir, entry);
    const parsed = await loadSingleFile(full).catch(() => null);
    if (!parsed) continue;
    const key = parsed.symbol;
    const current = groups.get(key) ?? { candles15m: [], candles5m: [] };
    if (parsed.timeframe === '15m') current.candles15m = parsed.candles;
    if (parsed.timeframe === '5m') current.candles5m = parsed.candles;
    groups.set(key, current);
  }

  const symbols: ReplayDatasetSymbol[] = [];
  for (const [symbol, pair] of groups) {
    const candles15m = dedupeAndFilterCompleted(pair.candles15m, M15);
    const candles5m = dedupeAndFilterCompleted(pair.candles5m, M5);
    if (candles15m.length > 0 && candles5m.length > 0) symbols.push({ symbol, candles15m, candles5m });
  }
  if (symbols.length === 0) return null;
  return { exchange: 'OKX', quoteCoin: 'USDC', symbols, sourcePath: maybeDir };
}

function contiguousObserved(candles: readonly Candle[], expected: number, intervalMs: number): boolean {
  if (candles.length !== expected) return false;
  for (let i = 1; i < candles.length; i += 1) {
    const prev = candles[i - 1];
    const cur = candles[i];
    if (!prev || !cur || cur.timestamp !== prev.timestamp + intervalMs) return false;
  }
  return true;
}

export function evaluateHorizon(
  assessmentPrice: number,
  rangeLow: number,
  rangeHigh: number,
  future15m: Candle[],
  horizonHours: HorizonHours
): HorizonOutcome {
  const expected = horizonHours * 4;
  const observed = future15m.slice(0, expected);
  const completeWindow = contiguousObserved(observed, expected, M15);

  let timeInsideCandles = 0;
  let downsideBreach = false;
  let upsideBreakout = false;
  let boundaryInteractions = 0;
  let minLow = Number.POSITIVE_INFINITY;
  let maxHigh = Number.NEGATIVE_INFINITY;

  for (const c of observed) {
    if (c.low < minLow) minLow = c.low;
    if (c.high > maxHigh) maxHigh = c.high;

    const inside = c.close >= rangeLow && c.close <= rangeHigh;
    if (inside) timeInsideCandles += 1;

    const touchedBoundary = c.low <= rangeLow || c.high >= rangeHigh;
    if (touchedBoundary) boundaryInteractions += 1;

    if (c.low < rangeLow) downsideBreach = true;
    if (c.high > rangeHigh) upsideBreakout = true;
  }

  const maxAdverseMovePercent =
    observed.length > 0 && Number.isFinite(minLow) && assessmentPrice > 0
      ? Number((((assessmentPrice - minLow) / assessmentPrice) * 100).toFixed(4))
      : 0;
  const maxFavorableMovePercent =
    observed.length > 0 && Number.isFinite(maxHigh) && assessmentPrice > 0
      ? Number((((maxHigh - assessmentPrice) / assessmentPrice) * 100).toFixed(4))
      : 0;

  const continuation = completeWindow && !downsideBreach && !upsideBreakout;

  return {
    horizonHours,
    completeWindow,
    expectedCandles15m: expected,
    observedCandles15m: observed.length,
    timeInsideRangeMs: timeInsideCandles * M15,
    timeInsideRangePercent: observed.length > 0 ? Number(((timeInsideCandles / observed.length) * 100).toFixed(4)) : 0,
    downsideBreach,
    upsideBreakout,
    boundaryInteractions,
    maxAdverseMovePercent: Math.max(0, maxAdverseMovePercent),
    maxFavorableMovePercent: Math.max(0, maxFavorableMovePercent),
    continuation
  };
}

export function runCalibrationReplay(dataset: ReplayDataset, options: ReplayInputOptions = {}): ReplayObservation[] {
  const minHistory = options.minHistoryCandles15m ?? 60;
  const horizons = options.horizons ?? DEFAULT_HORIZONS;
  const observations: ReplayObservation[] = [];

  for (const item of dataset.symbols) {
    const candles15m = item.candles15m;
    const candles5m = item.candles5m;

    for (let i = minHistory; i < candles15m.length; i += 1) {
      const current = candles15m[i];
      if (!current) continue;
      const now = current.timestamp + M15;
      const input15m = candles15m.slice(0, i + 1);
      const input5m = candles5m.filter((c) => c.timestamp + M5 <= now);

      let output: Opportunity;
      try {
        output = analyzeOpportunity({
          symbol: item.symbol,
          exchange: 'OKX',
          quoteCoin: 'USDC',
          ticker: { price: current.close, turnover24h: 0, timestamp: now },
          candles15m: input15m,
          candles5m: input5m,
          now,
          ...(options.fees ? { fees: options.fees } : {}),
          ...(options.order ? { order: options.order } : {})
        });
      } catch {
        continue;
      }

      const future15m = candles15m.filter((c) => c.timestamp > current.timestamp);
      const horizonResults: Record<string, HorizonOutcome> = {};
      for (const horizon of horizons) {
        if (output.range) {
          horizonResults[`${horizon}h`] = evaluateHorizon(
            current.close,
            output.range.low,
            output.range.high,
            future15m,
            horizon
          );
        }
      }

      observations.push({
        symbol: item.symbol,
        assessmentTimestamp: new Date(now).toISOString(),
        assessmentTimeMs: now,
        status: output.status,
        stability: output.range?.stability ?? null,
        widthCategory: output.range?.category ?? null,
        positionZone: output.range?.zone ?? null,
        price: current.close,
        rangeHigh: output.range?.high ?? null,
        rangeLow: output.range?.low ?? null,
        rangeWidthPercent: output.range?.widthPercent ?? null,
        rangePositionPercent: output.range?.positionPercent ?? null,
        reasons: output.reasons,
        horizons: horizonResults
      });
    }
  }

  observations.sort((a, b) => a.assessmentTimeMs - b.assessmentTimeMs || a.symbol.localeCompare(b.symbol));
  return observations;
}

function safeRate(num: number, den: number): number | null {
  if (den <= 0) return null;
  return Number(((num / den) * 100).toFixed(4));
}

export function computeStatusHorizonStats(observations: ReplayObservation[], horizons: readonly HorizonHours[]): StatusHorizonStats[] {
  const statuses: StatusHorizonStats['status'][] = ['READY_TO_LAUNCH', 'DOWNSIDE_RISK', 'UP_BREAKOUT', 'WAIT_RANGE'];
  const out: StatusHorizonStats[] = [];

  for (const status of statuses) {
    for (const horizon of horizons) {
      const key = `${horizon}h`;
      const pool = observations.filter((o) => o.status === status && o.horizons[key]);
      const measurable = pool.filter((o) => o.horizons[key]?.completeWindow);
      const successful = measurable.filter((o) => o.horizons[key]!.continuation).length;
      const downside = measurable.filter((o) => o.horizons[key]!.downsideBreach).length;
      const upside = measurable.filter((o) => o.horizons[key]!.upsideBreakout).length;

      const falseReady =
        status === 'READY_TO_LAUNCH'
          ? safeRate(measurable.filter((o) => !o.horizons[key]!.continuation || o.horizons[key]!.downsideBreach).length, measurable.length)
          : null;

      const missedOpportunity =
        status === 'READY_TO_LAUNCH'
          ? null
          : safeRate(measurable.filter((o) => o.horizons[key]!.continuation).length, measurable.length);

      out.push({
        status,
        horizonHours: horizon,
        sampleSize: pool.length,
        measurableSampleSize: measurable.length,
        successfulContinuations: successful,
        downsideBreaches: downside,
        upsideBreakouts: upside,
        falseReadyRate: falseReady,
        missedOpportunityRate: missedOpportunity
      });
    }
  }

  return out;
}

function aggregateSegmentation(
  observations: ReplayObservation[],
  horizons: readonly HorizonHours[],
  selector: (o: ReplayObservation) => string | null
): Record<string, Record<string, { sampleSize: number; continuations: number; downsideBreaches: number; upsideBreakouts: number }>> {
  const out: Record<string, Record<string, { sampleSize: number; continuations: number; downsideBreaches: number; upsideBreakouts: number }>> = {};
  for (const o of observations) {
    const segment = selector(o) ?? 'UNAVAILABLE';
    out[segment] ??= {};
    for (const horizon of horizons) {
      const key = `${horizon}h`;
      const h = o.horizons[key];
      if (!h || !h.completeWindow) continue;
      out[segment]![key] ??= { sampleSize: 0, continuations: 0, downsideBreaches: 0, upsideBreakouts: 0 };
      const cell = out[segment]![key]!;
      cell.sampleSize += 1;
      if (h.continuation) cell.continuations += 1;
      if (h.downsideBreach) cell.downsideBreaches += 1;
      if (h.upsideBreakout) cell.upsideBreakouts += 1;
    }
  }
  return out;
}

export function buildCalibrationReport(
  dataset: ReplayDataset,
  observations: ReplayObservation[],
  horizons: readonly HorizonHours[] = DEFAULT_HORIZONS
): CalibrationReport {
  const perInstrument = dataset.symbols.map((s) => {
    const first = s.candles15m[0]?.timestamp ?? null;
    const last = s.candles15m.at(-1)?.timestamp ?? null;
    return {
      symbol: s.symbol,
      candles15m: s.candles15m.length,
      candles5m: s.candles5m.length,
      start: first === null ? null : new Date(first).toISOString(),
      end: last === null ? null : new Date(last + M15).toISOString()
    };
  });

  return {
    generatedAt: new Date().toISOString(),
    datasetCoverage: {
      sourcePath: dataset.sourcePath,
      exchange: dataset.exchange,
      quoteCoin: dataset.quoteCoin,
      instruments: dataset.symbols.length,
      instrumentSymbols: dataset.symbols.map((s) => s.symbol).sort(),
      perInstrument
    },
    evaluatedSignals: observations.length,
    observations,
    statsByStatusHorizon: computeStatusHorizonStats(observations, horizons),
    segmentation: {
      byWidthCategory: aggregateSegmentation(observations, horizons, (o) => o.widthCategory),
      byStability: aggregateSegmentation(observations, horizons, (o) => o.stability),
      byPositionZone: aggregateSegmentation(observations, horizons, (o) => o.positionZone)
    },
    limitations: [
      'This calibration replay is observational only and does not place or manage orders.',
      'Outcomes depend on archived dataset quality and completeness of closed 15m/5m candles.',
      'Missed-opportunity rates for non-ready statuses are heuristic and not causal proofs.',
      'No threshold optimization is performed in this tool.'
    ]
  };
}

function fmtRate(num: number, den: number): string {
  if (den <= 0) return 'n/a';
  return `${((num / den) * 100).toFixed(2)}%`;
}

export function renderCalibrationReportMarkdown(report: CalibrationReport): string {
  const lines: string[] = [];
  lines.push('# Spot Grid Real Market Calibration and Replay Report');
  lines.push('');
  lines.push(`Generated at: ${report.generatedAt}`);
  lines.push('');
  lines.push('## Dataset coverage');
  lines.push(`- Source: ${report.datasetCoverage.sourcePath}`);
  lines.push(`- Exchange: ${report.datasetCoverage.exchange}`);
  lines.push(`- Quote coin: ${report.datasetCoverage.quoteCoin}`);
  lines.push(`- Instruments: ${report.datasetCoverage.instruments}`);
  lines.push(`- Evaluated signals: ${report.evaluatedSignals}`);
  lines.push('');

  lines.push('## Results by status and horizon');
  lines.push('| Status | Horizon | Sample | Measurable | Continuations | Downside breaches | Upside breakouts | False-ready rate | Missed-opportunity rate |');
  lines.push('|---|---:|---:|---:|---:|---:|---:|---:|---:|');
  for (const row of report.statsByStatusHorizon) {
    lines.push(
      `| ${row.status} | ${row.horizonHours}h | ${row.sampleSize} | ${row.measurableSampleSize} | ${row.successfulContinuations} | ${row.downsideBreaches} | ${row.upsideBreakouts} | ${row.falseReadyRate === null ? 'n/a' : `${row.falseReadyRate.toFixed(2)}%`} | ${row.missedOpportunityRate === null ? 'n/a' : `${row.missedOpportunityRate.toFixed(2)}%`} |`
    );
  }
  lines.push('');

  const segSections: Array<[string, CalibrationReport['segmentation'][keyof CalibrationReport['segmentation']]]> = [
    ['Range width category', report.segmentation.byWidthCategory],
    ['Stability class', report.segmentation.byStability],
    ['Range position zone', report.segmentation.byPositionZone]
  ];

  for (const [title, data] of segSections) {
    lines.push(`## Segmentation by ${title}`);
    lines.push('| Segment | Horizon | Sample | Continuation rate | Downside breach rate | Upside breakout rate |');
    lines.push('|---|---:|---:|---:|---:|---:|');
    for (const segment of Object.keys(data).sort()) {
      const byH = data[segment]!;
      for (const hKey of Object.keys(byH).sort((a, b) => Number(a.replace('h', '')) - Number(b.replace('h', '')))) {
        const cell = byH[hKey]!;
        lines.push(
          `| ${segment} | ${hKey} | ${cell.sampleSize} | ${fmtRate(cell.continuations, cell.sampleSize)} | ${fmtRate(cell.downsideBreaches, cell.sampleSize)} | ${fmtRate(cell.upsideBreakouts, cell.sampleSize)} |`
        );
      }
    }
    lines.push('');
  }

  const falseReadyExample = report.observations.find((o) =>
    o.status === 'READY_TO_LAUNCH' &&
    Object.values(o.horizons).some((h) => h.completeWindow && h.downsideBreach)
  );
  const falseNegativeExample = report.observations.find((o) =>
    o.status === 'WAIT_RANGE' && Object.values(o.horizons).some((h) => h.completeWindow && h.continuation)
  );

  lines.push('## Example observations');
  if (falseReadyExample) {
    lines.push(
      `- False-ready candidate: ${falseReadyExample.symbol} at ${falseReadyExample.assessmentTimestamp}, status ${falseReadyExample.status}, reasons: ${falseReadyExample.reasons.join(', ') || 'none'}.`
    );
  } else {
    lines.push('- No false-ready example found in this dataset slice.');
  }
  if (falseNegativeExample) {
    lines.push(
      `- Potential missed opportunity: ${falseNegativeExample.symbol} at ${falseNegativeExample.assessmentTimestamp}, status ${falseNegativeExample.status}, reasons: ${falseNegativeExample.reasons.join(', ') || 'none'}.`
    );
  } else {
    lines.push('- No measurable missed-opportunity example found in this dataset slice.');
  }
  lines.push('');

  lines.push('## Limitations');
  for (const limitation of report.limitations) lines.push(`- ${limitation}`);
  lines.push('');
  return lines.join('\n');
}

export async function writeCalibrationReport(outputDir: string, report: CalibrationReport): Promise<{ jsonPath: string; markdownPath: string }> {
  await mkdir(outputDir, { recursive: true });
  const jsonPath = path.join(outputDir, 'spot-grid-calibration-report.json');
  const markdownPath = path.join(outputDir, 'spot-grid-calibration-report.md');
  await writeFile(jsonPath, JSON.stringify(report, null, 2), 'utf8');
  await writeFile(markdownPath, renderCalibrationReportMarkdown(report), 'utf8');
  return { jsonPath, markdownPath };
}

export function calibrationImportFormatMarkdown(): string {
  return [
    '# Spot Grid Calibration Import Format',
    '',
    'No compatible archived OKX USDC spot dataset was found.',
    'Provide one of the following formats:',
    '',
    '1. Manifest JSON (`spot-grid-calibration-v1`):',
    '',
    '```json',
    '{',
    '  "formatVersion": "spot-grid-calibration-v1",',
    '  "exchange": "OKX",',
    '  "quoteCoin": "USDC",',
    '  "instruments": [',
    '    {',
    '      "symbol": "BTC-USDC",',
    '      "candles15m": [[timestamp, open, high, low, close, volume, turnover, 1], ...],',
    '      "candles5m": [[timestamp, open, high, low, close, volume, turnover, 1], ...]',
    '    }',
    '  ]',
    '}',
    '```',
    '',
    '2. Directory of per-symbol JSON files with existing candle-cache style objects:',
    '- `SYMBOL_15m.json` and `SYMBOL_5m.json`',
    '- `source` must include `okx`',
    '- `symbol` must be a USDC spot symbol',
    '- `candles` must be chronological OHLCV rows',
    '',
    'Only completed candles are used. No data is fabricated by this tool.'
  ].join('\n');
}
