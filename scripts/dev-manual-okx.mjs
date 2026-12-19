import { spawn } from 'node:child_process';

const isWindows = process.platform === 'win32';
const commands = isWindows
  ? [
      ['cmd', ['/d', '/s', '/c', 'firebase emulators:start --only functions --project demo-tbot']],
      ['cmd', ['/d', '/s', '/c', 'pnpm run dev:apis']],
      ['cmd', ['/d', '/s', '/c', 'pnpm --dir apps/web start']],
    ]
  : [
      ['firebase', ['emulators:start', '--only', 'functions', '--project', 'demo-tbot']],
      ['pnpm', ['run', 'dev:apis']],
      ['pnpm', ['--dir', 'apps/web', 'start']],
    ];

const children = commands.map(([command, args]) => spawn(command, args, {
  stdio: 'inherit',
  detached: !isWindows,
}));
let stopping = false;

async function stop(exitCode = 0) {
  if (stopping) return;
  stopping = true;
  const exits = children.map((child) => child.exitCode !== null || child.signalCode !== null
    ? Promise.resolve()
    : new Promise((resolve) => child.once('exit', resolve)));
  for (const child of children) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    try {
      if (isWindows) child.kill('SIGTERM');
      else process.kill(-child.pid, 'SIGTERM');
    } catch {
      child.kill('SIGTERM');
    }
  }
  await Promise.race([
    Promise.all(exits),
    new Promise((resolve) => setTimeout(resolve, 5_000)),
  ]);
  process.exit(exitCode);
}

process.on('SIGINT', () => stop(130));
process.on('SIGTERM', () => stop(143));

for (const child of children) {
  child.on('error', (error) => {
    console.error(`Failed to start local scanner service: ${error.message}`);
    stop(1);
  });
  child.on('exit', (code) => {
    if (!stopping) stop(code ?? 1);
  });
}
