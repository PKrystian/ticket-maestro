// Pre-flight check before a load-test session. Read-only: it changes no data.
// Usage: pnpm perf:check
import { spawnSync } from 'node:child_process';

const BASE_URL = (process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
const AUTH_URL = (process.env.AUTH_EMULATOR_URL ?? 'http://localhost:9099').replace(/\/$/, '');
if (!/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(BASE_URL)) throw new Error('perf:check only inspects a local API.');
const users = Number(process.env.LOAD_USERS ?? 500);
const results = [];
async function check(name, fn, hint) {
  try { const detail = await fn(); results.push(true); console.log(`✓ ${name}${detail ? ` — ${detail}` : ''}`); }
  catch (error) { results.push(false); console.log(`✗ ${name} — ${error instanceof Error ? error.message : error}${hint ? `\n    → ${hint}` : ''}`); }
}
const json = async (url, init) => { const response = await fetch(url, init); const body = await response.json().catch(() => ({})); if (!response.ok) throw new Error(`HTTP ${response.status} ${typeof body.error === 'object' ? body.error?.message ?? '' : body.error ?? ''}`.trim()); return { response, body }; };
const signIn = email => json(`${AUTH_URL}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password: 'TicketMaestro123!', returnSecureToken: true }) });

await check('k6 is installed', () => { const result = spawnSync('k6', ['version'], { encoding: 'utf8' }); if (result.error || result.status !== 0) throw new Error('k6 not found on PATH'); return result.stdout.trim().split('\n')[0]; }, 'Install k6: https://grafana.com/docs/k6/latest/set-up/install-k6/ (macOS: brew install k6)');
await check('API is ready', async () => { await json(`${BASE_URL}/readyz`); return BASE_URL; }, 'Start the stack with `pnpm dev` (do not run docker compose at the same time).');
await check('Rate limiter is off for local load tests', async () => {
  const { response } = await json(`${BASE_URL}/api/events?pageSize=1`);
  if (response.headers.get('ratelimit-policy') || response.headers.get('ratelimit')) throw new Error('rate limit headers present — k6 would hit HTTP 429');
}, 'Restart `pnpm dev` (it sets RATE_LIMIT_MAX=0 locally) or export RATE_LIMIT_MAX=0 for the API.');
await check('Metrics endpoint responds', async () => { const response = await fetch(`${BASE_URL}/metrics`); if (!response.ok) throw new Error(`HTTP ${response.status}`); return `${BASE_URL}/metrics`; });
await check(`Load users exist (load-0001 … load-${String(users).padStart(4, '0')})`, async () => { await signIn('load-0001@ticketmaestro.local'); await signIn(`load-${String(users).padStart(4, '0')}@ticketmaestro.local`); }, 'Run `pnpm perf:prepare`.');
await check('10-ticket fixture is fresh (10/10 available)', async () => {
  const { body } = await json(`${BASE_URL}/api/events/load-oversale-event/availability`);
  if (body.available !== 10 || body.capacity !== 10) throw new Error(`available ${body.available}/${body.capacity}`);
}, 'Run `pnpm reset:oversale` (or `pnpm perf:prepare`) before every oversale run.');
await check('200-seat fixture is fresh (no seat taken)', async () => {
  const { body } = await json(`${BASE_URL}/api/events/load-seat-event/seats`);
  if (body.taken.length !== 0 || body.capacity !== 200) throw new Error(`${body.taken.length} seats taken of ${body.capacity}`);
}, 'Run `pnpm reset:seats` (or `pnpm perf:prepare`) before every seats run.');

const failed = results.filter(ok => !ok).length;
console.log(failed ? `\n${failed} check(s) failed.` : '\nAll checks passed — ready for load tests.');
process.exitCode = failed ? 1 : 0;
