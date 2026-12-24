import { CommonModule } from '@angular/common';
import { ChangeDetectorRef, Component, DestroyRef, inject } from '@angular/core';
import { takeUntilDestroyed } from '@angular/core/rxjs-interop';
import { FormBuilder, ReactiveFormsModule, Validators } from '@angular/forms';
import { Subscription } from 'rxjs';
import { CoinAnalysisModalComponent } from './coin-analysis-modal.component';
import { formatPrecisionPrice } from './price-formatter.utils';
import { ScannerService, SpotGridOpportunity } from './scanner.service';

type Filter = 'ALL' | 'PREFERRED' | 'WIDE' | 'LOW' | 'READY' | 'DOWNSIDE';
type Sort = 'status' | 'stability' | 'width' | 'duration' | 'profit';

@Component({
  selector: 'app-scanner', standalone: true,
  imports: [CommonModule, ReactiveFormsModule, CoinAnalysisModalComponent],
  templateUrl: './scanner.component.html',
  styleUrls: ['./spot-grid.component.scss'],
})
export class ScannerComponent {
  private readonly service = inject(ScannerService);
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
  state: 'loading' | 'success' | 'empty' | 'error' = 'loading';
  opportunities: SpotGridOpportunity[] = [];
  generatedAt: string | null = null;
  total = 0;
  warnings: string[] = [];
  unresolved: unknown = null;
  filter: Filter = 'ALL';
  sort: Sort | null = null;
  direction: 'asc' | 'desc' = 'desc';
  expanded = new Set<string>();
  selected: SpotGridOpportunity | null = null;
  notice = '';

  constructor() {
    const timer = setInterval(() => { this.now = Date.now(); this.cdr.markForCheck(); }, 30_000);
    this.destroyRef.onDestroy(() => clearInterval(timer));
    this.scan();
  }

  scan(): void {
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
    this.request = this.service.getSpotGridOpportunities({
      ...(minTurnover != null ? { minTurnover } : {}),
      ...(limit != null ? { limit } : {}),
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
    const statusOrder: Record<SpotGridOpportunity['status'], number> = {
      READY_TO_LAUNCH: 5, WAIT_LOW_ZONE: 4, WAIT_RANGE: 3, RANGE_INVALID: 2, DOWNSIDE_RISK: 1, UP_BREAKOUT: 0,
    };
    const stabilityOrder = { STABLE: 2, DEVELOPING: 1, UNSTABLE: 0 };
    const value = (item: SpotGridOpportunity): number | null => {
      switch (this.sort) {
        case 'status': return statusOrder[item.status];
        case 'stability': return item.range ? stabilityOrder[item.range.stability] : null;
        case 'width': return item.range?.widthPercent ?? null;
        case 'duration': return item.range?.durationMs ?? null;
        case 'profit': return item.gridProfit.netCycleReturnPercent;
        default: return null;
      }
    };
    return filtered.sort((a, b) => {
      const left = value(a), right = value(b);
      if (left === null) return right === null ? 0 : 1;
      if (right === null) return -1;
      return (left - right) * (this.direction === 'asc' ? 1 : -1);
    });
  }

  sortBy(column: Sort): void {
    this.direction = this.sort === column && this.direction === 'desc' ? 'asc' : 'desc';
    this.sort = column;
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
}
