# VFA V3 (TradingView Pine v6)

This directory contains the baseline V2 script and the V3 split architecture.

## Files

- `vfa-v2.pine` — Original baseline (preserved unchanged).
- `vfa-v3-dashboard.pine` — Overlay dashboard (LONG / SHORT / WAIT).
- `vfa-v3-delta.pine` — Delta panel (histogram, EMA 5/20, normalized Delta %).
- `vfa-v3-cvd.pine` — CVD panel (CVD line, CVD EMA, reset modes).

## Important data model note

All volume direction values are **estimated** from candle position (`OHLCV`), not true exchange aggressor-side prints.

## Shared calculation block (kept identical in all V3 scripts)

1. `vol = na(volume) ? 0 : volume`
2. `candleRange = high - low`
3. `buyRatio = candleRange > 0 ? (close - low) / candleRange : 0.5`
4. `buyVolume = vol * buyRatio`
5. `sellVolume = vol - buyVolume`
6. `delta = buyVolume - sellVolume`
7. `deltaPercent = vol > 0 ? delta / vol * 100 : 0`
8. `volumeAverage = ta.sma(vol, avgLength)`
9. `volumeSpike = vol > volumeAverage * spikeMultiplier`
10. CVD is accumulated with selectable reset mode.

## Signal engine (Dashboard)

### Required conditions

- **LONG** requires all:
  - `delta > 0`
  - Buy Pressure (`deltaPercent >= pressureLevel`)
  - Bullish CVD confirmation (`cvd > cvdEma` and `cvd > cvd[1]`)

- **SHORT** requires all:
  - `delta < 0`
  - Sell Pressure (`deltaPercent <= -pressureLevel`)
  - Bearish CVD confirmation (`cvd < cvdEma` and `cvd < cvd[1]`)

- **WAIT** when:
  - directional inputs conflict, or
  - neither LONG nor SHORT has sufficient confirmation

### Volume Spike behavior

`volumeSpike` is **additional confirmation only**. It is not mandatory for LONG/SHORT.

## Repainting control

Input: `Signal mode`

- `Confirmed Candle` (default):
  - live bar uses prior confirmed bar values
  - signals are effectively close-confirmed and non-repainting
- `Intrabar`:
  - values and states update during the open bar
  - useful for early indication, but can change before close

## CVD reset modes

Input: `CVD reset`

- `Never Reset` (default, V2 parity)
- `Daily Reset` (reset on day boundary)
- `Session Reset` (reset when configured session starts)

Session input is `Session (for Session Reset)`.

## Alerts

### Dashboard

- `VFA V3 Long`
- `VFA V3 Short`
- `VFA V3 Wait`
- `VFA V3 Volume Spike`
- `VFA V3 Buy Pressure`
- `VFA V3 Sell Pressure`

### Delta panel

- `VFA V3 Delta Positive`
- `VFA V3 Delta Negative`
- `VFA V3 Volume Spike`
- `VFA V3 Missing Volume`
- `VFA V3 Zero Volume`

### CVD panel

- `VFA V3 CVD Bull Confirm`
- `VFA V3 CVD Bear Confirm`
- `VFA V3 CVD Reset`
- `VFA V3 Missing Volume`
- `VFA V3 Zero Volume`

## Installation

1. Open TradingView Pine Editor.
2. Add each script from this folder as separate indicators.
3. Use:
   - Dashboard on main chart.
   - Delta in panel 1.
   - CVD in panel 2.

## Validation notes

Implemented checks in code:
- zero-volume handling (`deltaPercent = 0` when `vol == 0`)
- missing-volume handling (`na(volume)` sanitized to `0`, with alert flags)
- shared formulas aligned across all 3 scripts

Manual chart validation still required on TradingView for:
- 1m / 5m / 15m behavior
- visual rendering preferences
- broker/symbol-specific volume peculiarities

## Known limitations

- Normalized Delta % is plotted in the Delta panel with volume-based series; scaling may require user preference tuning.
- Session reset depends on chart exchange/session definitions.
- Pine cannot access true aggressor flow from this model; values remain estimation-based.
