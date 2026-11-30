import type { NextFunction, Request, Response } from 'express';
import type { Transaction } from 'firebase-admin/firestore';
import { db } from './firebase.js';

/**
 * Minimal in-process metrics in the Prometheus text format (no extra dependency).
 * Counters are per API process; they reset on restart, so read them right after a load test run.
 */
const BUCKETS_MS = [5, 10, 25, 50, 100, 250, 500, 1000, 2500, 5000, 10000];
interface Histogram { buckets: number[]; sum: number; count: number }
const requests = new Map<string, number>();
const latency = new Map<string, Histogram>();
const apiErrors = new Map<string, number>();
const txAttempts = new Map<string, number>();
const txCommits = new Map<string, number>();
const txFailures = new Map<string, number>();
const startedAt = Date.now();

const inc = (map: Map<string, number>, key: string, by = 1) => map.set(key, (map.get(key) ?? 0) + by);
const label = (value: string) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"');

export function metricsMiddleware(req: Request, res: Response, next: NextFunction) {
  const start = process.hrtime.bigint();
  res.on('finish', () => {
    // Route templates (not raw URLs) keep label cardinality bounded.
    const route = req.route?.path ? `${req.baseUrl}${String(req.route.path)}` : req.path.startsWith('/api') ? 'unmatched' : 'static';
    const ms = Number(process.hrtime.bigint() - start) / 1e6;
    inc(requests, `${req.method}|${route}|${res.statusCode}`);
    const key = `${req.method}|${route}`;
    const histogram = latency.get(key) ?? { buckets: BUCKETS_MS.map(() => 0), sum: 0, count: 0 };
    BUCKETS_MS.forEach((bound, index) => { if (ms <= bound) histogram.buckets[index]!++; });
    histogram.sum += ms; histogram.count++;
    latency.set(key, histogram);
  });
  next();
}

export function recordApiError(code: string) { inc(apiErrors, code); }

/** `db.runTransaction` that counts attempts, so retries caused by contention become visible. */
export async function trackedTransaction<T>(name: string, fn: (tx: Transaction) => Promise<T>): Promise<T> {
  try {
    const result = await db.runTransaction(tx => { inc(txAttempts, name); return fn(tx); });
    inc(txCommits, name);
    return result;
  } catch (error) {
    inc(txFailures, name);
    throw error;
  }
}

export function renderMetrics(): string {
  const lines: string[] = [];
  lines.push('# HELP ticketmaestro_uptime_seconds Seconds since the API process started.', '# TYPE ticketmaestro_uptime_seconds gauge', `ticketmaestro_uptime_seconds ${((Date.now() - startedAt) / 1000).toFixed(0)}`);
  lines.push('# HELP ticketmaestro_http_requests_total HTTP responses by method, route template and status.', '# TYPE ticketmaestro_http_requests_total counter');
  for (const [key, value] of requests) { const [method, route, status] = key.split('|'); lines.push(`ticketmaestro_http_requests_total{method="${method}",route="${label(route!)}",status="${status}"} ${value}`); }
  lines.push('# HELP ticketmaestro_http_request_duration_ms Response time histogram in milliseconds.', '# TYPE ticketmaestro_http_request_duration_ms histogram');
  for (const [key, histogram] of latency) {
    const [method, route] = key.split('|');
    const labels = `method="${method}",route="${label(route!)}"`;
    BUCKETS_MS.forEach((bound, index) => lines.push(`ticketmaestro_http_request_duration_ms_bucket{${labels},le="${bound}"} ${histogram.buckets[index]}`));
    lines.push(`ticketmaestro_http_request_duration_ms_bucket{${labels},le="+Inf"} ${histogram.count}`, `ticketmaestro_http_request_duration_ms_sum{${labels}} ${histogram.sum.toFixed(1)}`, `ticketmaestro_http_request_duration_ms_count{${labels}} ${histogram.count}`);
  }
  lines.push('# HELP ticketmaestro_api_errors_total API error responses by error code (e.g. SEATS_TAKEN, INSUFFICIENT_INVENTORY).', '# TYPE ticketmaestro_api_errors_total counter');
  for (const [code, value] of apiErrors) lines.push(`ticketmaestro_api_errors_total{code="${label(code)}"} ${value}`);
  lines.push('# HELP ticketmaestro_tx_attempts_total Firestore transaction attempts; attempts above commits+failures are contention retries.', '# TYPE ticketmaestro_tx_attempts_total counter');
  for (const [name, value] of txAttempts) lines.push(`ticketmaestro_tx_attempts_total{tx="${name}"} ${value}`);
  lines.push('# TYPE ticketmaestro_tx_commits_total counter');
  for (const [name, value] of txCommits) lines.push(`ticketmaestro_tx_commits_total{tx="${name}"} ${value}`);
  lines.push('# TYPE ticketmaestro_tx_failures_total counter');
  for (const [name, value] of txFailures) lines.push(`ticketmaestro_tx_failures_total{tx="${name}"} ${value}`);
  return `${lines.join('\n')}\n`;
}

export function resetMetrics() { for (const map of [requests, latency, apiErrors, txAttempts, txCommits, txFailures]) map.clear(); }
