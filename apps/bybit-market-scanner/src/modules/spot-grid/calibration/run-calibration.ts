import path from 'node:path';
import {
  buildCalibrationReport,
  calibrationImportFormatMarkdown,
  loadReplayDataset,
  runCalibrationReplay,
  writeCalibrationReport
} from './index.js';

interface Args {
  inputPath: string;
  outputDir: string;
}

function parseArgs(argv: string[]): Args {
  const map = new Map<string, string>();
  for (let i = 0; i < argv.length; i += 1) {
    const key = argv[i];
    if (key === '--') continue;
    const value = argv[i + 1];
    if (!key || !key.startsWith('--') || value === undefined) continue;
    map.set(key.slice(2), value);
    i += 1;
  }

  const inputPath = map.get('input') ?? path.resolve(process.cwd(), 'data/backtest/candles');
  const outputDir = map.get('output') ?? path.resolve(process.cwd(), 'data/backtest/reports/spot-grid-calibration');
  return { inputPath, outputDir };
}

async function main(): Promise<void> {
  const { inputPath, outputDir } = parseArgs(process.argv.slice(2));
  const dataset = await loadReplayDataset(inputPath);

  if (!dataset) {
    const { writeFile, mkdir } = await import('node:fs/promises');
    await mkdir(outputDir, { recursive: true });
    const guidePath = path.join(outputDir, 'spot-grid-calibration-import-format.md');
    await writeFile(guidePath, calibrationImportFormatMarkdown(), 'utf8');
    // eslint-disable-next-line no-console
    console.log(`No compatible dataset found at ${inputPath}. Wrote import guide to ${guidePath}`);
    return;
  }

  const observations = runCalibrationReplay(dataset);
  const report = buildCalibrationReport(dataset, observations);
  const paths = await writeCalibrationReport(outputDir, report);
  // eslint-disable-next-line no-console
  console.log(`Calibration report generated: ${paths.jsonPath}`);
  // eslint-disable-next-line no-console
  console.log(`Calibration report generated: ${paths.markdownPath}`);
}

main().catch((error) => {
  // eslint-disable-next-line no-console
  console.error('Spot-grid calibration failed', error);
  process.exitCode = 1;
});
