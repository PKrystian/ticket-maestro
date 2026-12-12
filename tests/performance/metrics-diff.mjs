// Server-side view of a load test: compares two snapshots of the API's /metrics endpoint
// (taken before and after the test) and prints per-route latency percentiles, status codes,
// API error codes and Firestore transaction retries for exactly that window.
//
// Read-only: it sends one GET /metrics per snapshot. Works against the local stack and against
// a deployment that runs with METRICS_ENABLED=true (production disables /metrics by default and
// has no reset endpoint, so a before/after difference is the only way to isolate one test run).
//
// Usage:
//   node tests/performance/metrics-diff.mjs [BASE_URL]                 interactive: snapshot, run your test, press Enter, report
//   node tests/performance/metrics-diff.mjs snapshot <file> [BASE_URL] save one snapshot to a JSON file
//   node tests/performance/metrics-diff.mjs diff <before> <after>      report from two saved snapshots
// BASE_URL defaults to $BASE_URL or http://localhost:8080.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline/promises';

const RESULTS_DIR = new URL('./results/', import.meta.url);
const IGNORED_ROUTES = new Set(['/metrics', '/metrics/reset']);

function baseUrl(arg) {
  return (arg ?? process.env.BASE_URL ?? 'http://localhost:8080').replace(/\/$/, '');
}

function parseLabels(text) {
  const labels = {};
  for (const match of text.matchAll(/(\w+)="((?:[^"\\]|\\.)*)"/g)) labels[match[1]] = match[2].replace(/\\(.)/g, '$1');
  return labels;
}

/** Prometheus text → plain counters keyed so two snapshots can be subtracted. */
function parseMetrics(text) {
  const snapshot = { uptime: 0, requests: {}, histograms: {}, errors: {}, tx: { attempts: {}, commits: {}, failures: {} } };
  for (const line of text.split('\n')) {
    if (!line || line.startsWith('#')) continue;
    const match = line.match(/^(\w+)(?:\{(.*)\})?\s+(\S+)$/);
    if (!match) continue;
    const [, name, rawLabels = '', rawValue] = match;
    const value = Number(rawValue);
    const l = parseLabels(rawLabels);
    const routeKey = `${l.method} ${l.route}`;
    switch (name) {
      case 'ticketmaestro_uptime_seconds': snapshot.uptime = value; break;
      case 'ticketmaestro_http_requests_total': snapshot.requests[`${routeKey}|${l.status}`] = value; break;
      case 'ticketmaestro_http_request_duration_ms_bucket': (snapshot.histograms[routeKey] ??= { buckets: {}, sum: 0, count: 0 }).buckets[l.le] = value; break;
      case 'ticketmaestro_http_request_duration_ms_sum': (snapshot.histograms[routeKey] ??= { buckets: {}, sum: 0, count: 0 }).sum = value; break;
      case 'ticketmaestro_http_request_duration_ms_count': (snapshot.histograms[routeKey] ??= { buckets: {}, sum: 0, count: 0 }).count = value; break;
      case 'ticketmaestro_api_errors_total': snapshot.errors[l.code] = value; break;
      case 'ticketmaestro_tx_attempts_total': snapshot.tx.attempts[l.tx] = value; break;
      case 'ticketmaestro_tx_commits_total': snapshot.tx.commits[l.tx] = value; break;
      case 'ticketmaestro_tx_failures_total': snapshot.tx.failures[l.tx] = value; break;
    }
  }
  return snapshot;
}

async function takeSnapshot(url) {
  let response;
  try {
    response = await fetch(`${url}/metrics`, { signal: AbortSignal.timeout(120_000) });
  } catch (error) {
    throw new Error(`Brak odpowiedzi z ${url}/metrics (${error instanceof Error ? error.message : error}).`);
  }
  if (response.status === 404) throw new Error(`${url}/metrics zwraca 404 — endpoint jest wyłączony. Na Render ustaw METRICS_ENABLED=true (Environment) i poczekaj na ponowne wdrożenie.`);
  if (!response.ok) throw new Error(`${url}/metrics zwraca HTTP ${response.status}.`);
  return { url, takenAt: new Date().toISOString(), ...parseMetrics(await response.text()) };
}

const minus = (after = 0, before = 0) => after - before;

function diffSnapshots(before, after) {
  // Counters live in process memory: a restart (Render sleep, redeploy, crash) resets them.
  const restarted = after.uptime < before.uptime;
  const base = restarted ? { requests: {}, histograms: {}, errors: {}, tx: { attempts: {}, commits: {}, failures: {} } } : before;

  const routes = {};
  for (const [key, hist] of Object.entries(after.histograms)) {
    const route = key.slice(key.indexOf(' ') + 1);
    if (IGNORED_ROUTES.has(route)) continue;
    const prev = base.histograms[key] ?? { buckets: {}, sum: 0, count: 0 };
    const count = minus(hist.count, prev.count);
    if (count <= 0) continue;
    const buckets = Object.fromEntries(Object.entries(hist.buckets).map(([le, value]) => [le, minus(value, prev.buckets[le])]));
    routes[key] = { count, sumMs: minus(hist.sum, prev.sum), buckets, statuses: {} };
  }
  for (const [key, value] of Object.entries(after.requests)) {
    const [routeKey, status] = key.split('|');
    const delta = minus(value, base.requests[key]);
    if (delta > 0 && routes[routeKey]) routes[routeKey].statuses[status] = delta;
  }

  const errors = {};
  for (const [code, value] of Object.entries(after.errors)) { const delta = minus(value, base.errors[code]); if (delta > 0) errors[code] = delta; }

  const tx = {};
  for (const name of new Set([...Object.keys(after.tx.attempts), ...Object.keys(after.tx.commits), ...Object.keys(after.tx.failures)])) {
    const attempts = minus(after.tx.attempts[name], base.tx.attempts[name]);
    const commits = minus(after.tx.commits[name], base.tx.commits[name]);
    const failures = minus(after.tx.failures[name], base.tx.failures[name]);
    if (attempts || commits || failures) tx[name] = { attempts, commits, failures, retries: attempts - commits - failures };
  }

  const windowSeconds = (Date.parse(after.takenAt) - Date.parse(before.takenAt)) / 1000;
  return { url: after.url, from: before.takenAt, to: after.takenAt, windowSeconds, restarted, routes, errors, tx };
}

/** Percentile from cumulative histogram buckets, linearly interpolated inside the bucket. */
function percentile(buckets, count, q) {
  const bounds = Object.keys(buckets).filter(le => le !== '+Inf').map(Number).sort((a, b) => a - b);
  const target = q * count;
  let previousBound = 0; let previousCount = 0;
  for (const bound of bounds) {
    const cumulative = buckets[String(bound)] ?? 0;
    if (cumulative >= target) {
      const inBucket = cumulative - previousCount;
      return inBucket > 0 ? previousBound + ((target - previousCount) / inBucket) * (bound - previousBound) : bound;
    }
    previousBound = bound; previousCount = cumulative;
  }
  return Infinity; // above the largest bucket
}

const fmtMs = value => (value === Infinity ? `>${10_000}` : value < 10 ? value.toFixed(1) : Math.round(value).toString());

function printReport(report) {
  console.log(`\nMetryki serwera: ${report.url}`);
  console.log(`Okno: ${report.from} → ${report.to} (${report.windowSeconds.toFixed(0)} s)`);
  if (report.restarted) console.log('UWAGA: proces API zrestartował się w trakcie (uśpienie, wdrożenie albo awaria). Liczniki się wyzerowały, więc wynik obejmuje tylko czas od restartu.');

  const rows = Object.entries(report.routes).sort((a, b) => b[1].count - a[1].count).map(([key, r]) => {
    const statuses = Object.entries(r.statuses).sort().map(([s, n]) => `${s}:${n}`).join(' ');
    return [key, String(r.count), (r.count / Math.max(report.windowSeconds, 1)).toFixed(1), fmtMs(r.sumMs / r.count), fmtMs(percentile(r.buckets, r.count, 0.5)), fmtMs(percentile(r.buckets, r.count, 0.95)), fmtMs(percentile(r.buckets, r.count, 0.99)), statuses];
  });
  if (!rows.length) { console.log('\nW tym oknie serwer nie obsłużył żadnych zapytań (poza /metrics).'); return; }
  const header = ['Endpoint', 'Zapytań', 'req/s', 'śr. ms', 'p50 ms', 'p95 ms', 'p99 ms', 'Statusy'];
  const widths = header.map((h, i) => Math.max(h.length, ...rows.map(row => row[i].length)));
  const line = cells => cells.map((cell, i) => (i === 0 || i === cells.length - 1 ? cell.padEnd(widths[i]) : cell.padStart(widths[i]))).join('  ');
  console.log(`\n${line(header)}\n${widths.map(w => '-'.repeat(w)).join('  ')}`);
  rows.forEach(row => console.log(line(row)));
  console.log('Percentyle są szacowane z przedziałów histogramu (5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000 ms).');

  if (Object.keys(report.errors).length) {
    console.log('\nKody błędów API:');
    for (const [code, n] of Object.entries(report.errors).sort((a, b) => b[1] - a[1])) console.log(`  ${code}: ${n}`);
  }
  if (Object.keys(report.tx).length) {
    console.log('\nTransakcje Firestore (ponowienia = konflikty przy jednoczesnym dostępie):');
    for (const [name, t] of Object.entries(report.tx)) console.log(`  ${name}: prób ${t.attempts}, zatwierdzonych ${t.commits}, nieudanych ${t.failures}, ponowień ${t.retries}`);
  }
}

function saveReport(report) {
  mkdirSync(RESULTS_DIR, { recursive: true });
  const file = new URL(`metrics-diff-${report.to.replace(/[:.]/g, '-')}.json`, RESULTS_DIR);
  writeFileSync(file, JSON.stringify(report, null, 2));
  console.log(`\nRaport zapisany: ${decodeURIComponent(file.pathname.replace(/^\/([A-Za-z]:)/, '$1'))}`);
}

const [mode, ...args] = process.argv.slice(2);
try {
  if (mode === 'snapshot') {
    if (!args[0]) throw new Error('Podaj plik: snapshot <plik.json> [BASE_URL]');
    const snapshot = await takeSnapshot(baseUrl(args[1]));
    writeFileSync(args[0], JSON.stringify(snapshot, null, 2));
    console.log(`Zapisano migawkę ${snapshot.url}/metrics do ${args[0]}`);
  } else if (mode === 'diff') {
    if (!args[0] || !args[1]) throw new Error('Podaj dwa pliki: diff <przed.json> <po.json>');
    const report = diffSnapshots(JSON.parse(readFileSync(args[0], 'utf8')), JSON.parse(readFileSync(args[1], 'utf8')));
    printReport(report); saveReport(report);
  } else {
    const url = baseUrl(mode);
    console.log(`Migawka „przed” z ${url}/metrics …`);
    const before = await takeSnapshot(url);
    console.log(`OK (proces działa od ${before.uptime} s). Uruchom teraz test obciążeniowy w innym terminalu.`);
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    await rl.question('Gdy test się skończy, naciśnij Enter… ');
    rl.close();
    const after = await takeSnapshot(url);
    const report = diffSnapshots(before, after);
    printReport(report); saveReport(report);
  }
} catch (error) {
  console.error(`Błąd: ${error instanceof Error ? error.message : error}`);
  process.exit(1);
}
