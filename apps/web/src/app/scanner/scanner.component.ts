import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subscription } from 'rxjs';
import { MarketSelectionService } from '../market-selection.service';
import { CoinAnalysisModalComponent } from './coin-analysis-modal.component';
import { formatPrecisionPrice } from './price-formatter.utils';
import { ScannerService, SpotGridOpportunity } from './scanner.service';

type Filter = 'ALL' | 'PREFERRED' | 'WIDE' | 'LOW' | 'READY' | 'DOWNSIDE';
type SortColumn =
  | 'symbol'
  | 'price'
  | 'turnover24h'
  | 'status'
  | 'rangeLowHigh'
  | 'width'
  | 'category'
  | 'positionZone'
  | 'stability'
  | 'duration'
  | 'profit'
  | 'assessedAt';
type SortDirection = 'asc' | 'desc';
type DurationSelection = '12h' | '24h';

interface ScannerUiSettingsV1 {
  version: 1;
  filter: Filter;
  minTurnover: number | null;
  limit: number;
  selectedDuration: DurationSelection;
  sort: SortColumn | null;
  direction: SortDirection;
  warningsExpanded: boolean;
}

const SETTINGS_STORAGE_KEY = 'spot-grid-ui-settings:v1';
const SETTINGS_VERSION = 1;

const STATUS_PRIORITY: SpotGridOpportunity['status'][] = [
  'READY_TO_LAUNCH',
  'WAIT_LOW_ZONE',
  'WAIT_RANGE',
  'RANGE_INVALID',
  'DOWNSIDE_RISK',
  'UP_BREAKOUT',
];

const STABILITY_PRIORITY: NonNullable<SpotGridOpportunity['range']>['stability'][] = ['UNSTABLE', 'DEVELOPING', 'STABLE'];

const RANGE_CATEGORY_PRIORITY: NonNullable<SpotGridOpportunity['range']>['category'][] = [
  'TOO_NARROW',
  'NARROW',
  'PREFERRED',
  'WIDE',
  'VERY_WIDE',
  'EXTREME',
];

const ZONE_PRIORITY = ['LOW', 'MID', 'HIGH'] as const;

@Component({
  selector: 'app-scanner', standalone: true,
  imports: [CommonModule, ReactiveFormsModule, CoinAnalysisModalComponent],
  templateUrl: './scanner.component.html',
  styleUrls: ['./spot-grid.component.scss'],
})
export class ScannerComponent {
  private readonly service = inject(ScannerService);
  private readonly marketSelection = inject(MarketSelectionService);
  private readonly fb = inject(FormBuilder);
  private readonly cdr = inject(ChangeDetectorRef);
  private readonly destroyRef = inject(DestroyRef);
  private request?: Subscription;
  private requestId = 0;
  private now = Date.now();
  private readonly assessmentMaxAgeMs = 15 * 60_000;
  readonly formatPrice = formatPrecisionPrice;
  readonly filters: Filter[] = ['ALL', 'PREFERRED', 'WIDE', 'LOW', 'READY', 'DOWNSIDE'];
  readonly form = this.fb.group({
    minTurnover: this.fb.control<number | null>(25000, [Validators.min(0)]),
    limit: this.fb.nonNullable.control(100, [Validators.required, Validators.min(1), Validators.max(500), Validators.pattern(/^[0-9]+$/)]),
  });
  state: 'loading' | 'success' | 'empty' | 'error' | 'unsupported' = 'loading';
  opportunities: SpotGridOpportunity[] = [];
  generatedAt: string | null = null;
  total = 0;
  warnings: string[] = [];
  unresolved: unknown = null;
  filter: Filter = 'ALL';
  sort: SortColumn | null = null;
  direction: SortDirection = 'asc';
  selectedDuration: DurationSelection = '12h';
  warningsExpanded = false;
  expanded = new Set<string>();
  selected: SpotGridOpportunity | null = null;
  notice = '';
  private hydratingSettings = true;

  constructor() {
    this.restoreSettings();
    this.form.valueChanges.pipe(takeUntilDestroyed(this.destroyRef)).subscribe(() => {
      if (!this.hydratingSettings) this.persistSettings();
    });
    this.hydratingSettings = false;
    const timer = setInterval(() => { this.now = Date.now(); this.cdr.markForCheck(); }, 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
    this.marketSelection.marketType$.pipe(takeUntilDestroyed(this.destroyRef)).subscribe((marketType) => {
      this.request?.unsubscribe();
      this.request = undefined;
      this.requestId += 1;
      this.opportunities = [];
      this.generatedAt = null;
      this.total = 0;
      this.warnings = [];
      this.unresolved = null;
      this.selected = null;
      this.expanded.clear();
      if (marketType === 'SPOT') this.scan(false);
      else {
        this.state = 'unsupported';
        this.cdr.markForCheck();
      }
    });
  }

  get isSpotMarket(): boolean {
    return this.marketSelection.marketType === 'SPOT';
  }

  scan(persist = true): void {
    if (!this.isSpotMarket) {
      this.state = 'unsupported';
      return;
    }
    if (this.form.invalid) return;
    this.request?.unsubscribe();
    const requestId = ++this.requestId;
    this.state = 'loading';
    this.opportunities = [];
    this.generatedAt = null;
    this.total = 0;
    this.warnings = [];
    this.unresolved = null;
    this.selected = null;
    this.expanded.clear();
    const { minTurnover, limit } = this.form.getRawValue();
    if (persist) this.persistSettings();
    this.request = this.service.getSpotGridOpportunities({
      ...(minTurnover != null ? { minTurnover } : {}),
      ...(limit != null ? { limit } : {}),
      duration: this.selectedDuration,
    }).pipe(takeUntilDestroyed(this.destroyRef)).subscribe({
      next: (result) => {
        if (requestId !== this.requestId) return;
        this.opportunities = result.opportunities;
        this.generatedAt = result.generatedAt;
        this.total = result.total;
        this.warnings = result.warnings;
        this.now = Date.now();
        this.unresolved = result.unresolvedSymbols ?? null;
        this.state = result.opportunities.length ? 'success' : 'empty';
        this.cdr.markForCheck();
      },
      error: () => {
        if (requestId !== this.requestId) return;
        this.state = 'error';
        this.cdr.markForCheck();
      },
    });
  }

  get visible(): SpotGridOpportunity[] {
    const filtered = this.opportunities.filter((item) => {
      switch (this.filter) {
        case 'PREFERRED': return item.range?.category === 'PREFERRED';
        case 'WIDE': return item.range != null && item.range.widthPercent > 8;
        case 'LOW': return item.range?.zone === 'LOW';
        case 'READY': return item.status === 'READY_TO_LAUNCH';
        case 'DOWNSIDE': return item.status === 'DOWNSIDE_RISK' || item.breakout.downsideRisk;
        default: return true;
      }
    });
    if (!this.sort) return filtered;

    return filtered
      .map((item, index) => ({ item, index }))
      .sort((left, right) => {
        const order = this.compareItems(left.item, right.item);
        return order !== 0 ? order : left.index - right.index;
      })
      .map((entry) => entry.item);
  }

  setFilter(filter: Filter): void {
    this.filter = filter;
    this.persistSettings();
  }

  setSelectedDuration(duration: DurationSelection): void {
    if (this.selectedDuration === duration) return;
    this.selectedDuration = duration;
    this.scan();
  }

  toggleWarnings(): void {
    this.warningsExpanded = !this.warningsExpanded;
    this.persistSettings();
  }

  toggleSort(column: SortColumn): void {
    if (this.sort !== column) {
      this.sort = column;
      this.direction = 'asc';
    }
    else if (this.direction === 'asc') {
      this.direction = 'desc';
    }
    else {
      this.sort = null;
      this.direction = 'asc';
    }
    this.persistSettings();
  }

  isSorted(column: SortColumn): boolean {
    return this.sort === column;
  }

  sortIndicator(column: SortColumn): string {
    if (this.sort !== column) return '↕';
    return this.direction === 'asc' ? '↑' : '↓';
  }

  ariaSort(column: SortColumn): 'none' | 'ascending' | 'descending' {
    if (this.sort !== column) return 'none';
    return this.direction === 'asc' ? 'ascending' : 'descending';
  }

  durationCoverageLabel(item: SpotGridOpportunity): string {
    if (!item.range) return '';
    const windowMs = this.selectedDuration === '12h' ? 12 * 60 * 60_000 : 24 * 60 * 60_000;
    const percent = (item.range.durationMs / windowMs) * 100;
    return `${percent.toFixed(0)}% of ${this.selectedDuration} window`;
  }

  toggleDetails(item: SpotGridOpportunity): void {
    const key = `${item.exchange}:${item.symbol}`;
    if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key);
  }

  isExpanded(item: SpotGridOpportunity): boolean { return this.expanded.has(`${item.exchange}:${item.symbol}`); }

  assessmentAgeWarning(item: SpotGridOpportunity): string {
    const assessedAt = Date.parse(item.timestamps.assessedAt);
    if (!Number.isFinite(assessedAt) || assessedAt > this.now) return 'Assessment age unknown; refresh to reassess.';
    return this.now - assessedAt >= this.assessmentMaxAgeMs ? 'Assessment is at least 15 minutes old; refresh to reassess.' : '';
  }

  canChart(item: SpotGridOpportunity): boolean {
    const parts = item.symbol.split('-');
    return item.exchange === 'OKX' && parts.length === 2 && !!parts[0] && parts[1] === item.quoteCoin;
  }

  get unresolvedText(): string {
    if (this.unresolved == null || (Array.isArray(this.unresolved) && !this.unresolved.length)) return '';
    return typeof this.unresolved === 'string' ? this.unresolved : JSON.stringify(this.unresolved, null, 2);
  }

  get analysisText(): string {
    const item = this.selected;
    if (!item) return '';
    return [
      `${item.exchange} ${item.symbol} spot grid assessment`,
      `Assessed: ${item.timestamps.assessedAt}`,
      ...(this.assessmentAgeWarning(item) ? [this.assessmentAgeWarning(item)] : []),
      `Assessment ticker: ${item.timestamps.tickerAt ?? 'unknown'}`,
      `Status: ${item.status}`,
      `Range: ${item.range ? `${this.formatPrice(item.range.low)} – ${this.formatPrice(item.range.high)}` : 'not detected'}`,
      `Reasons: ${item.reasons.join(', ') || 'none'}`,
      `Stability reasons: ${item.range?.stabilityReasons.join(', ') || 'none'}`,
      `Grid profit: ${item.gridProfit.state}; net cycle: ${item.gridProfit.netCycleReturnPercent == null ? 'unknown' : `${item.gridProfit.netCycleReturnPercent}%`}`,
      `Fee assumptions: ${item.gridProfit.assumptions.join('; ') || 'none provided'}`,
      `Minimum order: ${item.gridProfit.minimumOrderWarning || 'not checked / unknown'}`,
      `Warnings: ${[...item.warnings, ...(item.gridProfit.minimumOrderWarning ? [item.gridProfit.minimumOrderWarning] : [])].join('; ') || 'none'}`,
    ].join('\n');
  }

  async copy(text: string): Promise<void> {
    try { await navigator.clipboard.writeText(text); this.notice = 'Assessment copied.'; }
    catch { this.notice = 'Could not copy assessment.'; }
    this.cdr.markForCheck();
  }

  private compareItems(a: SpotGridOpportunity, b: SpotGridOpportunity): number {
    switch (this.sort) {
      case 'symbol':
        return this.compareNullable(a.symbol, b.symbol, (left, right) => left.localeCompare(right));
      case 'price':
        return this.compareNullable(a.price, b.price, (left, right) => left - right);
      case 'turnover24h':
        return this.compareNullable(a.turnover24h, b.turnover24h, (left, right) => left - right);
      case 'status':
        return this.compareNullable(this.priorityIndex(STATUS_PRIORITY, a.status), this.priorityIndex(STATUS_PRIORITY, b.status), (left, right) => left - right);
      case 'rangeLowHigh': {
        const lowOrder = this.compareNullable(a.range?.low ?? null, b.range?.low ?? null, (left, right) => left - right);
        if (lowOrder !== 0) return lowOrder;
        return this.compareNullable(a.range?.high ?? null, b.range?.high ?? null, (left, right) => left - right);
      }
      case 'width':
        return this.compareNullable(a.range?.widthPercent ?? null, b.range?.widthPercent ?? null, (left, right) => left - right);
      case 'category': {
        const leftCategory = a.range?.category ?? null;
        const rightCategory = b.range?.category ?? null;
        const categoryOrder = this.compareNullable(
          leftCategory ? this.priorityIndex(RANGE_CATEGORY_PRIORITY, leftCategory) : null,
          rightCategory ? this.priorityIndex(RANGE_CATEGORY_PRIORITY, rightCategory) : null,
          (left, right) => left - right,
        );
        if (categoryOrder !== 0) return categoryOrder;
        return this.compareNullable(leftCategory, rightCategory, (left, right) => left.localeCompare(right));
      }
      case 'positionZone': {
        const posOrder = this.compareNullable(a.range?.positionPercent ?? null, b.range?.positionPercent ?? null, (left, right) => left - right);
        if (posOrder !== 0) return posOrder;
        const leftZone = a.range?.zone ?? null;
        const rightZone = b.range?.zone ?? null;
        const zoneOrder = this.compareNullable(
          leftZone ? this.priorityIndex(ZONE_PRIORITY, leftZone as (typeof ZONE_PRIORITY)[number]) : null,
          rightZone ? this.priorityIndex(ZONE_PRIORITY, rightZone as (typeof ZONE_PRIORITY)[number]) : null,
          (left, right) => left - right,
        );
        if (zoneOrder !== 0) return zoneOrder;
        return this.compareNullable(leftZone, rightZone, (left, right) => left.localeCompare(right));
      }
      case 'stability':
        return this.compareNullable(
          a.range?.stability ? this.priorityIndex(STABILITY_PRIORITY, a.range.stability) : null,
          b.range?.stability ? this.priorityIndex(STABILITY_PRIORITY, b.range.stability) : null,
          (left, right) => left - right,
        );
      case 'duration':
        return this.compareNullable(a.range?.durationMs ?? null, b.range?.durationMs ?? null, (left, right) => left - right);
      case 'profit':
        return this.compareNullable(a.gridProfit.netCycleReturnPercent, b.gridProfit.netCycleReturnPercent, (left, right) => left - right);
      case 'assessedAt':
        return this.compareNullable(this.parseTimestamp(a.timestamps.assessedAt), this.parseTimestamp(b.timestamps.assessedAt), (left, right) => left - right);
      default:
        return 0;
    }
  }

  private compareNullable<T>(left: T | null, right: T | null, compare: (a: T, b: T) => number): number {
    if (left == null) return right == null ? 0 : 1;
    if (right == null) return -1;
    const value = compare(left, right);
    return this.direction === 'asc' ? value : -value;
  }

  private parseTimestamp(value: string | null): number | null {
    if (!value) return null;
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }

  private priorityIndex<const T extends readonly string[]>(items: T, value: T[number]): number {
    const index = items.indexOf(value);
    return index >= 0 ? index : items.length;
  }

  private restoreSettings(): void {
    const raw = this.readSettings();
    if (!raw) return;
    this.filter = raw.filter;
    this.sort = raw.sort;
    this.direction = raw.direction;
    this.selectedDuration = raw.selectedDuration;
    this.warningsExpanded = raw.warningsExpanded;
    this.form.patchValue({ minTurnover: raw.minTurnover, limit: raw.limit }, { emitEvent: false });
  }

  private persistSettings(): void {
    if (typeof localStorage === 'undefined') return;
    const { minTurnover, limit } = this.form.getRawValue();
    const settings: ScannerUiSettingsV1 = {
      version: SETTINGS_VERSION,
      filter: this.filter,
      minTurnover: minTurnover ?? null,
      limit: limit ?? 100,
      selectedDuration: this.selectedDuration,
      sort: this.sort,
      direction: this.direction,
      warningsExpanded: this.warningsExpanded,
    };
    try { localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(settings)); }
    catch { /* ignore persistence failures */ }
  }

  private readSettings(): ScannerUiSettingsV1 | null {
    if (typeof localStorage === 'undefined') return null;
    const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
    if (!raw) return null;
    try {
      const parsed = JSON.parse(raw) as Partial<ScannerUiSettingsV1>;
      if (parsed.version !== SETTINGS_VERSION) return null;
      if (!this.isFilter(parsed.filter)) return null;
      if (!this.isDurationSelection(parsed.selectedDuration)) return null;
      if (!this.isSortDirection(parsed.direction)) return null;
      if (!this.isOptionalSortColumn(parsed.sort)) return null;
      if (typeof parsed.warningsExpanded !== 'boolean') return null;
      const minTurnover = this.normalizeMinTurnover(parsed.minTurnover);
      const limit = this.normalizeLimit(parsed.limit);
      return {
        version: SETTINGS_VERSION,
        filter: parsed.filter,
        minTurnover,
        limit,
        selectedDuration: parsed.selectedDuration,
        sort: parsed.sort,
        direction: parsed.direction,
        warningsExpanded: parsed.warningsExpanded,
      };
    }
    catch {
      return null;
    }
  }

  private isFilter(value: unknown): value is Filter {
    return typeof value === 'string' && this.filters.includes(value as Filter);
  }

  private isSortDirection(value: unknown): value is SortDirection {
    return value === 'asc' || value === 'desc';
  }

  private isDurationSelection(value: unknown): value is DurationSelection {
    return value === '12h' || value === '24h';
  }

  private isOptionalSortColumn(value: unknown): value is SortColumn | null {
    if (value == null) return true;
    return [
      'symbol',
      'price',
      'turnover24h',
      'status',
      'rangeLowHigh',
      'width',
      'category',
      'positionZone',
      'stability',
      'duration',
      'profit',
      'assessedAt',
    ].includes(value as SortColumn);
  }

  private normalizeMinTurnover(value: unknown): number | null {
    if (value == null) return null;
    return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : 25000;
  }

  private normalizeLimit(value: unknown): number {
    if (typeof value !== 'number' || !Number.isInteger(value) || value < 1 || value > 500) return 100;
    return value;
  }
}
