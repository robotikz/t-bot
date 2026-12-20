import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { afterEach, vi } from 'vitest';
import { App } from './app';

describe('App', () => {
  beforeEach(async () => {
    localStorage.removeItem('trading-theme');
    localStorage.removeItem('tbot.marketType');
    document.documentElement.removeAttribute('data-theme');
    await TestBed.configureTestingModule({
      imports: [App],
      providers: [provideRouter([])],
    })
      .compileComponents();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    localStorage.removeItem('trading-theme');
    document.documentElement.removeAttribute('data-theme');
  });

  it('should create the app', () => {
    const fixture = TestBed.createComponent(App);
    const app = fixture.componentInstance;
    expect(app).toBeTruthy();
  });

  it('should render app toolbar title', async () => {
    const fixture = TestBed.createComponent(App);
    await fixture.whenStable();
    const compiled = fixture.nativeElement as HTMLElement;
    expect(compiled.querySelector('mat-toolbar span')?.textContent).toContain('Trading Platform');
    expect(compiled.querySelector('button[routerLink="/dashboard"]')?.textContent?.trim()).toBe('Market Signals');
  });

  it('updates the shared market from the global selector', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const selector = fixture.nativeElement.querySelector('[aria-label="Global market"]') as HTMLSelectElement;
    expect(selector.value).toBe('SPOT');
    selector.value = 'UM_XPERP';
    selector.dispatchEvent(new Event('change'));
    expect(fixture.componentInstance.marketSelection.marketType).toBe('UM_XPERP');
    expect(localStorage.getItem('tbot.marketType')).toBe('UM_XPERP');
  });

  it('saves the chosen theme and restores it in a new app instance', () => {
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    const button = fixture.nativeElement.querySelector('.theme-toggle') as HTMLButtonElement;
    expect(button.getAttribute('aria-pressed')).toBe('true');
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    button.click();
    fixture.detectChanges();
    expect(button.getAttribute('aria-pressed')).toBe('false');
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    expect(localStorage.getItem('trading-theme')).toBe('light');
    fixture.destroy();

    document.documentElement.setAttribute('data-theme', 'dark');
    const restored = TestBed.createComponent(App);
    restored.detectChanges();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    (restored.nativeElement.querySelector('.theme-toggle') as HTMLButtonElement).click();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    expect(localStorage.getItem('trading-theme')).toBe('dark');
    restored.destroy();

    document.documentElement.removeAttribute('data-theme');
    const restoredDark = TestBed.createComponent(App);
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    restoredDark.destroy();
  });

  it('still switches themes when browser storage is unavailable', () => {
    vi.spyOn(Storage.prototype, 'getItem').mockImplementation(() => { throw new Error('blocked'); });
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
    const fixture = TestBed.createComponent(App);
    fixture.detectChanges();
    expect(document.documentElement.getAttribute('data-theme')).toBe('dark');
    (fixture.nativeElement.querySelector('.theme-toggle') as HTMLButtonElement).click();
    expect(document.documentElement.hasAttribute('data-theme')).toBe(false);
    fixture.destroy();
  });
});
