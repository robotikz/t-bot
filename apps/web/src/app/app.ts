import { DOCUMENT } from '@angular/common';
import { Component, inject } from '@angular/core';
import { MatButtonModule } from '@angular/material/button';
import { MatToolbarModule } from '@angular/material/toolbar';
import { RouterLink, RouterLinkActive, RouterOutlet } from '@angular/router';
import { MarketSelectionService, MarketType } from './market-selection.service';

@Component({
  selector: 'app-root',
  standalone: true,
  imports: [RouterOutlet, RouterLink, RouterLinkActive, MatToolbarModule, MatButtonModule],
  templateUrl: './app.html',
  styleUrl: './app.css',
})
export class App {
  private readonly document = inject(DOCUMENT);
  readonly marketSelection = inject(MarketSelectionService);
  darkMode = this.readTheme();

  onMarketChange(value: string): void {
    if (value === 'SPOT' || value === 'UM_XPERP') this.marketSelection.setMarketType(value as MarketType);
  }

  constructor() {
    this.applyTheme();
  }

  toggleTheme(): void {
    this.darkMode = !this.darkMode;
    this.applyTheme();
    try {
      this.document.defaultView?.localStorage.setItem('trading-theme', this.darkMode ? 'dark' : 'light');
    } catch {
      // The theme remains usable if browser storage is unavailable.
    }
  }

  private readTheme(): boolean {
    try {
      return this.document.defaultView?.localStorage.getItem('trading-theme') !== 'light';
    } catch {
      return true;
    }
  }

  private applyTheme(): void {
    if (this.darkMode) this.document.documentElement.setAttribute('data-theme', 'dark');
    else this.document.documentElement.removeAttribute('data-theme');
  }
}
