import { CommonModule } from '@angular/common';
import { AfterViewInit, ChangeDetectorRef, Component, EventEmitter, Input, OnChanges, OnDestroy, Output, SimpleChanges, inject } from '@angular/core';
import { ScannerCandidate, ScannerMarketType, ScannerService, SpotGridOpportunity } from './scanner.service';
import type { CandlestickSeries, CandlestickData, CrosshairMode } from 'lightweight-charts';
import {
  formatPrecisionPrice,
  getPricePrecisionConfig,
  PricePrecisionConfig,
} from './price-formatter.utils';
import { buildOkxLiveCandleSubscriptions, buildOkxLiveTickerSubscriptions, OkxLiveTimeframe, parseOkxLiveCandle, parseOkxLiveTicker } from './okx-live-data.utils';

interface ModalSectionsStorage {
  analysisDataExpanded: boolean;
  chartsExpanded: boolean;
  recommendedGridExpanded: boolean;
}

const MODAL_SECTIONS_STORAGE_KEY = 'tbot.scanner.modal.sections.v1';

const UTC_MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

function isDarkTheme(): boolean {
  return typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'dark';
}

function chartThemeOptions() {
  const dark = isDarkTheme();
  const gridColor = dark ? '#334155' : '#D6DCDE';
  const borderColor = dark ? '#64748b' : '#2B2B43';
  return {
    layout: { background: { color: dark ? '#0f172a' : '#fff' }, textColor: dark ? '#e2e8f0' : '#333' },
    grid: { vertLines: { color: gridColor }, horzLines: { color: gridColor } },
    rightPriceScale: { borderColor },
    timeScale: { borderColor },
  };
}

function formatMarketPrice(value: number | null | undefined): string {
  return formatPrecisionPrice(value);
}

export function formatAdaptiveMarketPrice(value: number | null | undefined): string {
  return formatPrecisionPrice(value);
}

export function formatAnalysisRange(low: number | null | undefined, high: number | null | undefined): string {
  if (low === null || low === undefined || high === null || high === undefined) {
    return 'N/A';
  }

  return `${formatPrecisionPrice(low)} - ${formatPrecisionPrice(high)}`;
}

export function formatChartTitle(symbol: string | null | undefined, timeframeLabel: string): string {
  const trimmedSymbol = symbol?.trim() || 'Charts';
  return `${trimmedSymbol} · ${timeframeLabel}`;
}

export function formatChartExportHeader(
  symbol: string | null | undefined,
  marketType: ScannerMarketType = 'SPOT',
): string {
  const trimmedSymbol = symbol?.trim() || 'Charts';
  return `${trimmedSymbol} — OKX ${marketType === 'SPOT' ? 'Spot' : 'USD UM X-Perps'}`;
}

export function formatChartTimeAxisLabel(time: any): string {
  if (time === null || time === undefined) {
    return '';
  }

  let date: Date;
  if (typeof time === 'number') {
    date = new Date(time * 1000);
  } else if (time instanceof Date) {
    date = time;
  } else if (typeof time === 'string') {
    date = new Date(time);
  } else if (typeof time === 'object' && 'year' in time && 'month' in time && 'day' in time) {
    date = new Date(Date.UTC(time.year, time.month - 1, time.day));
  } else {
    return '';
  }

  if (!Number.isFinite(date.getTime())) {
    return '';
  }

  const day = String(date.getUTCDate()).padStart(2, '0');
  const month = UTC_MONTHS[date.getUTCMonth()] ?? '';
  const hour = String(date.getUTCHours()).padStart(2, '0');
  const minute = String(date.getUTCMinutes()).padStart(2, '0');
  return `${day} ${month} ${hour}:${minute}`;
}

type ChartScreenshotSource = {
  takeScreenshot?: (addTopLayer?: boolean, includeCrosshair?: boolean) => HTMLCanvasElement | null;
};

export async function buildChartsExportCanvas(
  chart1h: ChartScreenshotSource | null | undefined,
  chart15m: ChartScreenshotSource | null | undefined,
  symbol: string | null | undefined,
): Promise<HTMLCanvasElement | null> {
  if (!chart1h || !chart15m) return null;

  if (typeof document !== 'undefined' && 'fonts' in document && (document as any).fonts?.ready) {
    try {
      await (document as any).fonts.ready;
    } catch {
      // ignore font readiness errors and continue
    }
  }

  await new Promise<void>((resolve) => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));

  const screenshot1h = chart1h.takeScreenshot?.(true, false) ?? null;
  const screenshot15m = chart15m.takeScreenshot?.(true, false) ?? null;
  if (!screenshot1h || !screenshot15m) return null;

  const padding = 24;
  const sectionGap = 28;
  const titleGap = 10;
  const titleFont = '600 20px Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';
  const titleHeight = 24;
  const chartWidth = Math.max(screenshot1h.width, screenshot15m.width);
  const chartHeight1 = titleHeight + titleGap + screenshot1h.height;
  const chartHeight2 = titleHeight + titleGap + screenshot15m.height;
  const width = chartWidth + padding * 2;
  const height = padding * 2 + chartHeight1 + sectionGap + chartHeight2;

  const out = document.createElement('canvas');
  out.width = width;
  out.height = height;
  const ctx = out.getContext('2d');
  if (!ctx) throw new Error('no-canvas-ctx');

  const dark = isDarkTheme();
  ctx.fillStyle = dark ? '#0f172a' : '#ffffff';
  ctx.fillRect(0, 0, width, height);
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = 'high';
  ctx.fillStyle = dark ? '#e2e8f0' : '#0f172a';
  ctx.font = titleFont;
  ctx.textBaseline = 'top';

  const trimmedSymbol = symbol?.trim() || 'Charts';
  const title1 = `${trimmedSymbol} · 1H`;
  const title15 = `${trimmedSymbol} · 15M`;
  const screenshot1hX = padding + Math.floor((chartWidth - screenshot1h.width) / 2);
  const screenshot15mX = padding + Math.floor((chartWidth - screenshot15m.width) / 2);

  let y = padding;
  ctx.fillText(title1, padding, y);
  y += titleHeight + titleGap;
  ctx.drawImage(screenshot1h, screenshot1hX, y);

  y += screenshot1h.height + sectionGap;
  ctx.fillText(title15, padding, y);
  y += titleHeight + titleGap;
  ctx.drawImage(screenshot15m, screenshot15mX, y);

  return out;
}

@Component({
  selector: 'app-coin-analysis-modal',
  standalone: true,
  imports: [CommonModule],
  templateUrl: './coin-analysis-modal.component.html',
  styleUrls: ['./coin-analysis-modal.component.scss', './coin-analysis-modal-dark.component.scss'],
})
export class CoinAnalysisModalComponent implements OnChanges, AfterViewInit, OnDestroy {
  private readonly scannerService = inject(ScannerService);
  private readonly cdr = inject(ChangeDetectorRef);
  readonly formatMarketPrice = formatMarketPrice;

  @Input() candidate: ScannerCandidate | null = null;
  @Input() opportunity: SpotGridOpportunity | null = null;
  @Input() assessmentAgeWarning = '';
  @Input() marketType: ScannerMarketType = 'SPOT';
  @Input() usdcExecution: any | null = null;
  @Input() analysisText: string | null = null;

  @Output() close = new EventEmitter<void>();
  @Output() copy = new EventEmitter<string>();
  @Output() notify = new EventEmitter<{ message: string; type?: 'info' | 'error' }>();

  chart1h: any = null;
  chart15m: any = null;
  series1h: any = null;
  series15m: any = null;
  priceLines1h: any[] = [];
  priceLines15m: any[] = [];
  private resizeObserver: ResizeObserver | null = null;
  private resizeWindowHandler: (() => void) | null = null;
  private themeObserver: MutationObserver | null = null;
  private chartRequestId = 0;
  private liveSessionId = 0;
  private liveSocket: WebSocket | null = null;
  private liveCandleSocket: WebSocket | null = null;
  private readonly liveConnectTimers = new Set<ReturnType<typeof setTimeout>>();
  private liveReconnectTimer: ReturnType<typeof setTimeout> | null = null;
  private liveFallbackTimer: ReturnType<typeof setInterval> | null = null;
  private liveWatchdog: ReturnType<typeof setInterval> | null = null;
  private readonly liveTimeoutMs = 30_000;
  private liveStartedAt = 0;
  private liveReceivedAt: Record<'ticker' | '1h' | '15m', number | null> = { ticker: null, '1h': null, '15m': null };
  private liveReconnectDelayMs = 2_000;
  private fallbackRequestId = 0;
  private readonly latestCandleTime: Record<OkxLiveTimeframe, number> = { '1h': 0, '15m': 0 };
  livePrice: number | null = null;
  liveTickerAt: string | null = null;
  liveDataStatus: 'CONNECTING' | 'LIVE' | 'REST FALLBACK' = 'CONNECTING';

  get selectedSymbol(): string | undefined { return this.opportunity?.symbol ?? this.candidate?.symbol; }

  isChartsLoading = false;
  status1h: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
  status15m: 'loading' | 'ready' | 'empty' | 'error' = 'loading';
  status1hMessage = 'Loading chart...';
  status15mMessage = 'Loading chart...';
  isAnalysisDataExpanded = true;
  isChartsExpanded = false;
  isRecommendedGridExpanded = false;

  constructor() {
    this.restoreSectionState();
  }

  ngAfterViewInit(): void {
    if (typeof document !== 'undefined' && typeof MutationObserver !== 'undefined') {
      this.themeObserver = new MutationObserver(() => {
        const options = chartThemeOptions();
        this.chart1h?.applyOptions(options);
        this.chart15m?.applyOptions(options);
      });
      this.themeObserver.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme'] });
    }
    void this.initOrUpdateCharts();
  }

  ngOnChanges(changes: SimpleChanges): void {
    if (
      (changes['candidate'] && !changes['candidate'].firstChange) ||
      (changes['opportunity'] && !changes['opportunity'].firstChange) ||
      (changes['marketType'] && !changes['marketType'].firstChange)
    ) {
      void this.initOrUpdateCharts();
    }
  }

  ngOnDestroy(): void {
    this.chartRequestId++;
    this.stopLiveData();
    this.themeObserver?.disconnect();
    this.themeObserver = null;
    this.destroyCharts();
  }

  requestCopyAnalysis(): void {
    this.copy.emit(this.analysisText ?? '');
  }

  requestClose(): void {
    this.close.emit();
  }

  async copyAnalysisAndCharts(): Promise<void> {
    const text = this.analysisText ?? '';

    try {
      const exportCanvas = await buildChartsExportCanvas(this.chart1h, this.chart15m, this.selectedSymbol);

      if (navigator.clipboard && (navigator.clipboard as any).write && typeof ClipboardItem !== 'undefined') {
        const clipboardPayload: Record<string, Blob | Promise<Blob>> = {};

        if (text) {
          clipboardPayload['text/plain'] = new Blob([text], { type: 'text/plain' });
        }

        if (exportCanvas) {
          const blob = await this.canvasToBlob(exportCanvas);
          if (blob) {
            clipboardPayload['image/png'] = blob;
          }
        }

        if (Object.keys(clipboardPayload).length > 0) {
          // @ts-ignore
          await navigator.clipboard.write([new ClipboardItem(clipboardPayload)]);
          this.notify.emit({ message: 'Analysis and charts copied to clipboard', type: 'info' });
          return;
        }
      }

      let copiedText = false;
      let copiedImage = false;

      if (text && navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(text);
        copiedText = true;
      }

      if (exportCanvas) {
        const blob = await this.canvasToBlob(exportCanvas);
        if (blob && navigator.clipboard && (navigator.clipboard as any).write && typeof ClipboardItem !== 'undefined') {
          // @ts-ignore
          await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
          copiedImage = true;
        } else {
          const url = exportCanvas.toDataURL('image/png');
          const a = document.createElement('a');
          a.href = url;
          a.download = `${this.selectedSymbol ?? 'charts'}.png`;
          document.body.appendChild(a);
          a.click();
          a.remove();
        }
      }

      if (copiedText && copiedImage) {
        this.notify.emit({ message: 'Analysis and charts copied to clipboard', type: 'info' });
      } else if (copiedText) {
        this.notify.emit({ message: 'Analysis copied. Chart downloaded as PNG', type: 'info' });
      } else if (copiedImage) {
        this.notify.emit({ message: 'Charts copied to clipboard', type: 'info' });
      } else {
        this.notify.emit({ message: 'Nothing to copy', type: 'error' });
      }
    } catch (error) {
      console.error('Copy analysis + charts error', error);
      this.notify.emit({ message: 'Failed to copy analysis + charts', type: 'error' });
    }
  }

  onAnalysisDataToggle(detailsElement: HTMLDetailsElement): void {
    this.isAnalysisDataExpanded = detailsElement.open;
    this.saveSectionState();
  }

  onChartsToggle(detailsElement: HTMLDetailsElement): void {
    this.isChartsExpanded = detailsElement.open;
    this.saveSectionState();
    if (this.isChartsExpanded) {
      setTimeout(() => {
        this.resizeCharts();
      }, 50);
    }
  }

  onRecommendedGridToggle(detailsElement: HTMLDetailsElement): void {
    this.isRecommendedGridExpanded = detailsElement.open;
    this.saveSectionState();
    if (this.isChartsExpanded) {
      setTimeout(() => {
        this.resizeCharts();
      }, 50);
    }
  }

  private async initOrUpdateCharts(): Promise<void> {
    const requestId = ++this.chartRequestId;
    const marketType = this.marketType;
    const symbol = this.selectedSymbol;
    this.stopLiveData();
    this.livePrice = this.opportunity ? null : this.candidate?.market.lastPrice ?? null;
    this.liveTickerAt = null;
    this.latestCandleTime['1h'] = 0;
    this.latestCandleTime['15m'] = 0;
    if (!symbol) {
      this.destroyCharts();
      this.isChartsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    const host1 = document.getElementById('chart-1h');
    const host15 = document.getElementById('chart-15m');
    if (!host1 || !host15) return;

    this.destroyCharts();
    this.isChartsLoading = true;
    this.status1h = 'loading';
    this.status15m = 'loading';
    this.status1hMessage = 'Loading chart...';
    this.status15mMessage = 'Loading chart...';
    this.cdr.markForCheck();

    try {
      // dynamic import to avoid bundler interop problems with lightweight-charts ESM/CJS
      const lc: any = await import('lightweight-charts');
      if (requestId !== this.chartRequestId || this.marketType !== marketType || this.selectedSymbol !== symbol) return;
      console.debug('lightweight-charts module:', lc);
      const createChart = lc.createChart ?? lc.default?.createChart;
      const runtimeCrosshairMode = lc.CrosshairMode ?? lc.default?.CrosshairMode;
      if (typeof createChart !== 'function') {
        console.error('lightweight-charts: createChart is not a function', lc);
        throw new Error('lightweight-charts import failed');
      }

      const precisionConfig = getPricePrecisionConfig(
        this.opportunity?.price ?? this.candidate?.market?.lastPrice,
        (this.candidate as any)?.tickSize ?? (this.usdcExecution as any)?.tickSize,
      );

      const themeOptions = chartThemeOptions();
      const sharedChartOptions = {
        ...themeOptions,
        crosshair: { mode: runtimeCrosshairMode?.Normal ?? 0 },
        rightPriceScale: {
          ...themeOptions.rightPriceScale,
          visible: true,
          autoScale: true,
          entireTextOnly: false,
          scaleMargins: {
            top: 0.1,
            bottom: 0.1,
          },
        },
        timeScale: {
          ...themeOptions.timeScale,
          timeVisible: true,
          secondsVisible: false,
          tickMarkFormatter: formatChartTimeAxisLabel,
        },
      };

      const seriesOptions = {
        upColor: '#16a34a',
        downColor: '#dc2626',
        borderVisible: false,
        priceFormat: {
          type: 'custom',
          formatter: (price: number) => formatPrecisionPrice(price, precisionConfig),
          minMove: precisionConfig.minMove,
        },
      };

      // create charts
      this.chart1h = createChart(host1, sharedChartOptions);
      // Prefer v5 API: addSeries(CandlestickSeries, options)
      const runtimeCandlestickSeries = lc.CandlestickSeries ?? lc.default?.CandlestickSeries;
      if (runtimeCandlestickSeries) {
        this.series1h = this.chart1h.addSeries(runtimeCandlestickSeries, seriesOptions);
      } else if (typeof (this.chart1h as any).addCandlestickSeries === 'function') {
        // fallback for v4 API
        this.series1h = (this.chart1h as any).addCandlestickSeries(seriesOptions);
      } else {
        console.error('lightweight-charts: no candlestick series API available for 1h', { chart: this.chart1h, lc });
        throw new Error('lightweight-charts candlestick API missing');
      }

      this.chart15m = createChart(host15, sharedChartOptions);
      if (runtimeCandlestickSeries) {
        this.series15m = this.chart15m.addSeries(runtimeCandlestickSeries, seriesOptions);
      } else if (typeof (this.chart15m as any).addCandlestickSeries === 'function') {
        this.series15m = (this.chart15m as any).addCandlestickSeries(seriesOptions);
      } else {
        console.error('lightweight-charts: no candlestick series API available for 15m', { chart: this.chart15m, lc });
        throw new Error('lightweight-charts candlestick API missing');
      }

      this.setupChartResizeObservers(host1, host15);
    } catch (error) {
      if (requestId !== this.chartRequestId) return;
      // if chart lib missing, notify and bail
      console.error('Chart init error', error);
      this.notify.emit({ message: 'Chart initialization failed', type: 'error' });
      this.isChartsLoading = false;
      this.cdr.markForCheck();
      return;
    }

    // each timeframe is loaded independently; one failing does not affect the other
    const run1h = this.loadAndRender(symbol, marketType, requestId, '1h', 100, 'series1h', (st, msg) => {
      this.status1h = st;
      this.status1hMessage = msg;
    }).then(() => {
      if (requestId !== this.chartRequestId || this.selectedSymbol !== symbol || this.marketType !== marketType) return;
      this.clearPriceLines();
      // draw support/resistance & grid range if present
      const s = this.opportunity ? this.opportunity.range?.low : this.candidate?.analysis1h?.support ?? this.usdcExecution?.analysis1h?.support;
      const r = this.opportunity ? this.opportunity.range?.high : this.candidate?.analysis1h?.resistance ?? this.usdcExecution?.analysis1h?.resistance;
      if (s !== undefined && r !== undefined) {
        this.addPriceLine(this.series1h, s, '#ff0000');
        this.addPriceLine(this.series1h, r, '#0070f3');
      }
    });
    const run15m = this.loadAndRender(symbol, marketType, requestId, '15m', 96, 'series15m', (st, msg) => {
      this.status15m = st;
      this.status15mMessage = msg;
    });

    await Promise.allSettled([run1h, run15m]);
    if (requestId !== this.chartRequestId) return;
    this.isChartsLoading = false;
    this.startLiveData(symbol, marketType);
    this.cdr.markForCheck();
  }

  private async loadAndRender(
    symbol: string,
    marketType: ScannerMarketType,
    requestId: number,
    timeframe: string,
    target: number,
    seriesKey: 'series1h' | 'series15m',
    setStatus: (st: 'loading' | 'ready' | 'empty' | 'error', msg: string) => void,
  ): Promise<void> {
    const series = this[seriesKey];
    const stale = () => requestId !== this.chartRequestId || this.selectedSymbol !== symbol || this.marketType !== marketType || this[seriesKey] !== series;
    try {
      const candles = this.validate(await this.fetchCandles(symbol, marketType, timeframe, target));

      if (stale() || !series) return;
      if (!candles.length) {
        setStatus('empty', `No ${timeframe.toUpperCase()} candle history available for ${symbol}.`);
      } else {
        series.setData(candles as any);
        const liveTimeframe: OkxLiveTimeframe = timeframe === '1h' ? '1h' : '15m';
        this.latestCandleTime[liveTimeframe] = Number(candles[candles.length - 1].time);
        (seriesKey === 'series1h' ? this.chart1h : this.chart15m)?.timeScale().fitContent();
        setStatus('ready', '');
      }
    } catch (error) {
      console.error(`Chart data error (${timeframe})`, error);
      if (stale()) return;
      setStatus('error', `Failed to load ${timeframe.toUpperCase()} candles.`);
    }
    this.cdr.markForCheck();
  }

  private startLiveData(symbol: string, marketType: ScannerMarketType): void {
    const sessionId = ++this.liveSessionId;
    this.liveReconnectDelayMs = 2_000;
    this.openLiveSockets(sessionId, symbol, marketType);
  }

  private openLiveSockets(sessionId: number, symbol: string, marketType: ScannerMarketType): void {
    if (sessionId !== this.liveSessionId) return;
    if (typeof WebSocket === 'undefined') {
      this.startRestFallback(sessionId, symbol, marketType);
      return;
    }

    this.liveStartedAt = Date.now();
    this.liveReceivedAt = { ticker: null, '1h': null, '15m': null };
    if (!this.liveFallbackTimer) this.liveDataStatus = 'CONNECTING';
    this.cdr.markForCheck();

    if (!this.openLiveDataSocket(sessionId, symbol, marketType, 'ticker')) return;
    if (!this.openLiveDataSocket(sessionId, symbol, marketType, 'candles')) return;
    if (this.liveWatchdog) clearInterval(this.liveWatchdog);
    this.liveWatchdog = setInterval(() => {
      const now = Date.now();
      if (Object.values(this.liveReceivedAt).some((time) => now - (time ?? this.liveStartedAt) >= this.liveTimeoutMs)) {
        this.failLiveStreams(sessionId, symbol, marketType);
      }
    }, 5_000);
  }

  private openLiveDataSocket(
    sessionId: number,
    symbol: string,
    marketType: ScannerMarketType,
    stream: 'ticker' | 'candles',
  ): boolean {
    const isTicker = stream === 'ticker';
    const existingSocket = isTicker ? this.liveSocket : this.liveCandleSocket;
    if (existingSocket && existingSocket.readyState < WebSocket.CLOSING) return true;
    let socket: WebSocket;
    try {
      socket = new WebSocket(isTicker ? 'wss://wseea.okx.com/ws/v5/public' : 'wss://wseea.okx.com/ws/v5/business');
    } catch {
      this.failLiveStreams(sessionId, symbol, marketType);
      return false;
    }
    if (isTicker) this.liveSocket = socket;
    else this.liveCandleSocket = socket;
    const ownsSocket = () => sessionId === this.liveSessionId && (isTicker ? this.liveSocket : this.liveCandleSocket) === socket;
    const connectTimer = setTimeout(() => {
      this.liveConnectTimers.delete(connectTimer);
      if (ownsSocket() && socket.readyState === WebSocket.CONNECTING) socket.close();
    }, 10_000);
    this.liveConnectTimers.add(connectTimer);

    socket.onopen = () => {
      if (!ownsSocket()) return;
      clearTimeout(connectTimer);
      this.liveConnectTimers.delete(connectTimer);
      const args = isTicker ? buildOkxLiveTickerSubscriptions(symbol) : buildOkxLiveCandleSubscriptions(symbol);
      socket.send(JSON.stringify({ op: 'subscribe', args }));
    };
    socket.onmessage = (event: MessageEvent) => {
      if (!ownsSocket()) return;
      try {
        if (JSON.parse(String(event.data))?.event === 'error') {
          this.failLiveStreams(sessionId, symbol, marketType);
          return;
        }
      } catch { /* Non-JSON frames do not establish data freshness. */ }
      this.handleLiveMessage(event.data, symbol);
    };
    socket.onerror = () => socket.close();
    socket.onclose = () => {
      clearTimeout(connectTimer);
      this.liveConnectTimers.delete(connectTimer);
      if (!ownsSocket()) return;
      this.failLiveStreams(sessionId, symbol, marketType);
    };
    return true;
  }

  private handleLiveMessage(raw: unknown, symbol: string): void {
    try {
      const message = JSON.parse(String(raw)) as {
        arg?: { channel?: string; instId?: string };
        data?: unknown[];
      };
      if (message.arg?.instId !== symbol || !Array.isArray(message.data)) return;
      if (message.arg.channel === 'tickers') {
        const price = parseOkxLiveTicker(message.data[0]);
        if (price !== null) {
          this.livePrice = price;
          const timestamp = Number((message.data[0] as { ts?: unknown })?.ts);
          this.liveTickerAt = Number.isFinite(timestamp) && timestamp > 0 && Number.isFinite(new Date(timestamp).getTime()) ? new Date(timestamp).toISOString() : null;
          if (this.liveTickerAt && timestamp <= Date.now() && Date.now() - timestamp < this.liveTimeoutMs) this.recordLiveData('ticker', timestamp);
          this.cdr.markForCheck();
        }
        return;
      }

      const timeframe = message.arg.channel === 'candle1H' ? '1h' : message.arg.channel === 'candle15m' ? '15m' : null;
      if (!timeframe) return;
      const candle = parseOkxLiveCandle(message.data[0]);
      const series = timeframe === '1h' ? this.series1h : this.series15m;
      if (!candle || !series || (candle.time as number) < this.latestCandleTime[timeframe]) return;
      try {
        series.update(candle as any);
        this.latestCandleTime[timeframe] = candle.time as number;
        this.recordLiveData(timeframe);
      } catch {
        // A late duplicate/out-of-order candle must not disrupt live charts.
      }
    } catch {
      // Ignore malformed public-stream frames.
    }
  }

  private recordLiveData(stream: 'ticker' | '1h' | '15m', receivedAt = Date.now()): void {
    const now = Date.now();
    this.liveReceivedAt[stream] = receivedAt;
    if (typeof WebSocket !== 'undefined' && this.liveSocket?.readyState === WebSocket.OPEN && this.liveCandleSocket?.readyState === WebSocket.OPEN &&
        Object.values(this.liveReceivedAt).every((time) => time !== null && now - time < this.liveTimeoutMs)) {
      this.fallbackRequestId++;
      this.liveReconnectDelayMs = 2_000;
      this.stopRestFallback();
      this.liveDataStatus = 'LIVE';
      this.cdr.markForCheck();
    }
  }

  private failLiveStreams(sessionId: number, symbol: string, marketType: ScannerMarketType): void {
    if (sessionId !== this.liveSessionId) return;
    if (this.liveWatchdog) clearInterval(this.liveWatchdog);
    this.liveWatchdog = null;
    const sockets = [this.liveSocket, this.liveCandleSocket];
    this.liveSocket = null;
    this.liveCandleSocket = null;
    for (const socket of sockets) if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
    this.startRestFallback(sessionId, symbol, marketType);
    this.scheduleLiveReconnect(sessionId, symbol, marketType);
  }

  private startRestFallback(sessionId: number, symbol: string, marketType: ScannerMarketType): void {
    if (sessionId !== this.liveSessionId || this.liveFallbackTimer) return;
    this.liveDataStatus = 'REST FALLBACK';
    this.refreshLiveRestData(sessionId, symbol, marketType);
    this.liveFallbackTimer = setInterval(() => this.refreshLiveRestData(sessionId, symbol, marketType), 30_000);
    this.cdr.markForCheck();
  }

  private async refreshLiveRestData(sessionId: number, symbol: string, marketType: ScannerMarketType): Promise<void> {
    const requestId = ++this.fallbackRequestId;
    try {
      const tickerQuery = new URLSearchParams({ marketType });
      const tickerResponse = await fetch(`/api/market/${encodeURIComponent(symbol)}?${tickerQuery}`);
      if (!tickerResponse.ok) throw new Error(`Ticker request failed: HTTP ${tickerResponse.status}`);
      const tickerPayload = await tickerResponse.json();
      if (sessionId !== this.liveSessionId || requestId !== this.fallbackRequestId || this.selectedSymbol !== symbol || this.marketType !== marketType) return;
      const price = Number(tickerPayload?.ticker?.lastPrice);
      if (Number.isFinite(price) && price > 0) {
        this.livePrice = price;
        const timestamp = Number(tickerPayload?.ticker?.timestamp);
        this.liveTickerAt = Number.isFinite(timestamp) && timestamp > 0 && Number.isFinite(new Date(timestamp).getTime()) ? new Date(timestamp).toISOString() : null;
      }

      await Promise.all(([
        ['1h', this.series1h],
        ['15m', this.series15m],
      ] as const).map(async ([timeframe, series]) => {
        const query = new URLSearchParams({ timeframe, limit: timeframe === '1h' ? '100' : '100', marketType });
        const response = await fetch(`/api/market/${encodeURIComponent(symbol)}/candles?${query}`);
        if (!response.ok) return;
        const payload = await response.json();
        const candles = this.validate(Array.isArray(payload?.candles) ? payload.candles : []);
        if (sessionId !== this.liveSessionId || requestId !== this.fallbackRequestId || this.selectedSymbol !== symbol || this.marketType !== marketType || !series || candles.length === 0) return;
        const latest = candles[candles.length - 1];
        if (Number(latest.time) >= this.latestCandleTime[timeframe]) {
          series.update(latest as any);
          this.latestCandleTime[timeframe] = Number(latest.time);
        }
      }));
      if (sessionId === this.liveSessionId) this.cdr.markForCheck();
    } catch {
      // Keep the last known values and retry on the next bounded fallback interval.
    }
  }

  private scheduleLiveReconnect(sessionId: number, symbol: string, marketType: ScannerMarketType): void {
    if (sessionId !== this.liveSessionId || this.liveReconnectTimer) return;
    const delay = this.liveReconnectDelayMs;
    this.liveReconnectDelayMs = Math.min(this.liveReconnectDelayMs * 2, 30_000);
    this.liveReconnectTimer = setTimeout(() => {
      this.liveReconnectTimer = null;
      this.openLiveSockets(sessionId, symbol, marketType);
    }, delay);
  }

  private stopRestFallback(): void {
    if (this.liveFallbackTimer) clearInterval(this.liveFallbackTimer);
    this.liveFallbackTimer = null;
  }

  private stopLiveData(): void {
    this.liveSessionId++;
    this.stopRestFallback();
    if (this.liveWatchdog) clearInterval(this.liveWatchdog);
    this.liveWatchdog = null;
    if (this.liveReconnectTimer) clearTimeout(this.liveReconnectTimer);
    this.liveReconnectTimer = null;
    for (const timer of this.liveConnectTimers) clearTimeout(timer);
    this.liveConnectTimers.clear();
    this.fallbackRequestId++;
    const socket = this.liveSocket;
    const candleSocket = this.liveCandleSocket;
    this.liveSocket = null;
    this.liveCandleSocket = null;
    if (socket && typeof WebSocket !== 'undefined' && socket.readyState < WebSocket.CLOSING) socket.close();
    if (candleSocket && typeof WebSocket !== 'undefined' && candleSocket.readyState < WebSocket.CLOSING) candleSocket.close();
  }

  private validate(rows: any[]): CandlestickData[] {
    const byTime = new Map<number, CandlestickData>();
    for (const e of rows) {
      if (e?.timestamp === undefined && !e?.openTime) continue;
      const time = e.timestamp !== undefined
        ? Math.floor(Number(e.timestamp) / 1000)
        : Math.floor(new Date(e.openTime).getTime() / 1000);
      const open = Number(e.open), high = Number(e.high), low = Number(e.low), close = Number(e.close);
      if (![time, open, high, low, close].every(Number.isFinite)) continue;
      byTime.set(time, { time: time as any, open, high, low, close });
    }
    return Array.from(byTime.values()).sort((a, b) => (a.time as number) - (b.time as number));
  }

  private fetchCandles(symbol: string, marketType: ScannerMarketType, timeframe: string, limit: number): Promise<any[]> {
    const query = new URLSearchParams({
      timeframe,
      limit: String(Math.max(100, Math.min(limit, 200))),
      marketType
    });
    return fetch(`/api/market/${encodeURIComponent(symbol)}/candles?${query.toString()}`)
      .then(async (response) => {
        if (!response.ok) throw new Error(`Market candle request failed: HTTP ${response.status}`);
        const result = await response.json();
        if (Array.isArray(result?.candles)) return result.candles;
        throw new Error('Market candles endpoint returned unexpected payload');
      });
  }

  private addPriceLine(series: any, price: number, color = '#ff0000'): void {
    if (!series || typeof series.createPriceLine !== 'function') return;
    try {
      const line = series.createPriceLine({ price, color, lineWidth: 1, lineStyle: 2 });
      if (series === this.series1h) this.priceLines1h.push(line);
      else this.priceLines15m.push(line);
    } catch {
      // ignore
    }
  }

  private clearPriceLines(): void {
    try {
      this.priceLines1h.forEach((l) => l && l.applyOptions && l.applyOptions({ visible: false }));
      this.priceLines15m.forEach((l) => l && l.applyOptions && l.applyOptions({ visible: false }));
    } catch {
      // ignore
    }
    this.priceLines1h = [];
    this.priceLines15m = [];
  }

  private setupChartResizeObservers(host1: HTMLElement, host15: HTMLElement): void {
    this.teardownChartResizeObservers();

    if (typeof ResizeObserver !== 'undefined') {
      this.resizeObserver = new ResizeObserver(() => {
        this.resizeCharts();
      });
      this.resizeObserver.observe(host1);
      this.resizeObserver.observe(host15);
    }

    if (typeof window !== 'undefined') {
      this.resizeWindowHandler = () => {
        this.resizeCharts();
      };
      window.addEventListener('resize', this.resizeWindowHandler, { passive: true });
    }
  }

  private teardownChartResizeObservers(): void {
    if (this.resizeObserver) {
      this.resizeObserver.disconnect();
      this.resizeObserver = null;
    }
    if (this.resizeWindowHandler && typeof window !== 'undefined') {
      window.removeEventListener('resize', this.resizeWindowHandler);
      this.resizeWindowHandler = null;
    }
  }

  private resizeCharts(): void {
    const host1 = document.getElementById('chart-1h');
    const host15 = document.getElementById('chart-15m');

    if (this.chart1h && host1) {
      const width = host1.clientWidth;
      const height = host1.clientHeight || 320;
      if (width > 0) {
        this.chart1h.resize(width, height);
        this.chart1h.timeScale().fitContent();
      }
    }

    if (this.chart15m && host15) {
      const width = host15.clientWidth;
      const height = host15.clientHeight || 320;
      if (width > 0) {
        this.chart15m.resize(width, height);
        this.chart15m.timeScale().fitContent();
      }
    }
  }

  private destroyCharts(): void {
    this.teardownChartResizeObservers();
    try {
      if (this.chart1h) {
        this.chart1h.remove();
        this.chart1h = null;
      }
      if (this.chart15m) {
        this.chart15m.remove();
        this.chart15m = null;
      }
    } catch {
      // ignore
    }
    this.series1h = null;
    this.series15m = null;
    this.priceLines1h = [];
    this.priceLines15m = [];
  }

  async copyChartsAsImage(): Promise<void> {
    try {
      const exportCanvas = await buildChartsExportCanvas(this.chart1h, this.chart15m, this.selectedSymbol);
      if (!exportCanvas) {
        this.notify.emit({ message: 'Charts not available', type: 'error' });
        return;
      }

      const ctx = exportCanvas.getContext('2d');
      if (!ctx) throw new Error('no-canvas-ctx');
      const blob = await this.canvasToBlob(exportCanvas);
      if (!blob) throw new Error('blob-failed');

      if (navigator.clipboard && (navigator.clipboard as any).write) {
        // @ts-ignore
        await navigator.clipboard.write([new ClipboardItem({ 'image/png': blob })]);
        this.notify.emit({ message: 'Charts copied to clipboard', type: 'info' });
        return;
      }

      const url = exportCanvas.toDataURL('image/png');
      const a = document.createElement('a');
      a.href = url;
      a.download = `${this.selectedSymbol ?? 'charts'}.png`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      this.notify.emit({ message: 'Chart downloaded as PNG', type: 'info' });
    } catch (error) {
      console.error('Copy/download charts error', error);
      this.notify.emit({ message: 'Failed to copy/download charts', type: 'error' });
    }
  }

  private async canvasToBlob(canvas: HTMLCanvasElement): Promise<Blob | null> {
    return await new Promise<Blob | null>((resolve) => canvas.toBlob((blob) => resolve(blob), 'image/png'));
  }

  private restoreSectionState(): void {
    const saved = this.readFromStorage<ModalSectionsStorage>(MODAL_SECTIONS_STORAGE_KEY);
    if (!saved || typeof saved !== 'object') {
      return;
    }

    this.isAnalysisDataExpanded = typeof saved.analysisDataExpanded === 'boolean' ? saved.analysisDataExpanded : true;
    this.isChartsExpanded = typeof saved.chartsExpanded === 'boolean' ? saved.chartsExpanded : false;
    this.isRecommendedGridExpanded = typeof saved.recommendedGridExpanded === 'boolean' ? saved.recommendedGridExpanded : false;
  }

  private saveSectionState(): void {
    this.writeToStorage<ModalSectionsStorage>(MODAL_SECTIONS_STORAGE_KEY, {
      analysisDataExpanded: this.isAnalysisDataExpanded,
      chartsExpanded: this.isChartsExpanded,
      recommendedGridExpanded: this.isRecommendedGridExpanded,
    });
  }

  private readFromStorage<T>(key: string): T | null {
    if (typeof localStorage === 'undefined') {
      return null;
    }

    try {
      const raw = localStorage.getItem(key);
      if (!raw) {
        return null;
      }

      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }

  private writeToStorage<T>(key: string, value: T): void {
    if (typeof localStorage === 'undefined') {
      return;
    }

    try {
      localStorage.setItem(key, JSON.stringify(value));
    } catch {
      // ignore storage write failures
    }
  }
}
