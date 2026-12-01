// Prepares the LOCAL emulator data for a load-test session (never touches a cloud project):
// 500 distinct load users, a fresh 10-ticket fixture, a fresh 200-seat fixture and zeroed API metrics.
// Usage: pnpm perf:prepare   (with `pnpm dev` already running)
import { spawnSync } from 'node:child_process';

const local = /^(127\.0\.0\.1|localhost):\d+$/;
const env = {
  ...process.env,
  FIREBASE_PROJECT_ID: process.env.FIREBASE_PROJECT_ID ?? 'ticket-maestro-local',
  FIREBASE_AUTH_EMULATOR_HOST: process.env.FIREBASE_AUTH_EMULATOR_HOST ?? '127.0.0.1:9099',
  FIRESTORE_EMULATOR_HOST: process.env.FIRESTORE_EMULATOR_HOST ?? '127.0.0.1:8081'
};
if (!local.test(env.FIREBASE_AUTH_EMULATOR_HOST) || !local.test(env.FIRESTORE_EMULATOR_HOST)) throw new Error('perf:prepare only works against local Firebase emulators.');
const users = Number(process.env.LOAD_USERS ?? 500);
const pnpm = process.platform === 'win32' ? 'pnpm.cmd' : 'pnpm';
const steps = [
  ['Building shared contracts', ['--filter', '@ticket-maestro/shared', 'build']],
  [`Seeding ${users} load users (load-0001…)`, ['--filter', '@ticket-maestro/api', 'seed', '--', `--load-users=${users}`]],
  ['Resetting 10-ticket fixture (load-oversale-event)', ['--filter', '@ticket-maestro/api', 'exec', 'tsx', 'src/scripts/reset-oversale.ts', 'load-oversale-event']],
  ['Resetting 200-seat fixture (load-seat-event)', ['--filter', '@ticket-maestro/api', 'exec', 'tsx', 'src/scripts/reset-oversale.ts', 'load-seat-event']]
];
for (const [title, args] of steps) {
  console.log(`\n▶ ${title}`);
  const result = spawnSync(pnpm, args, { stdio: 'inherit', env });
  if (result.status !== 0) { console.error(`✗ ${title} failed.`); process.exit(1); }
}
try {
  const response = await fetch('http://localhost:8080/metrics/reset', { method: 'POST' });
  console.log(response.ok ? '\n▶ API metrics zeroed (/metrics).' : `\n! Could not reset metrics (HTTP ${response.status}).`);
} catch { console.log('\n! API is not running on :8080 — start `pnpm dev`, metrics were not reset.'); }
console.log('\n✓ Ready. Check everything with: pnpm perf:check');
