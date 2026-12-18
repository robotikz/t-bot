import { Injectable } from '@angular/core';
import { BehaviorSubject, distinctUntilChanged } from 'rxjs';

export type MarketType = 'SPOT' | 'UM_XPERP';

const STORAGE_KEY = 'tbot.marketType';

@Injectable({ providedIn: 'root' })
export class MarketSelectionService {
  private readonly selection = new BehaviorSubject<MarketType>(this.readMarketType());
  readonly marketType$ = this.selection.asObservable().pipe(distinctUntilChanged());

  get marketType(): MarketType {
    return this.selection.value;
  }

  setMarketType(value: MarketType): void {
    if (value !== 'SPOT' && value !== 'UM_XPERP') return;
    if (value === this.selection.value) return;
    this.selection.next(value);
    try {
      localStorage.setItem(STORAGE_KEY, value);
    } catch {
      // Selection remains active if storage is unavailable.
    }
  }

  private readMarketType(): MarketType {
    try {
      return localStorage.getItem(STORAGE_KEY) === 'UM_XPERP' ? 'UM_XPERP' : 'SPOT';
    } catch {
      return 'SPOT';
    }
  }
}
