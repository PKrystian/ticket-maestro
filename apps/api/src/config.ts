import { z } from 'zod';
import { RESERVATION_HOLD_MS } from '@ticket-maestro/shared';

/**
 * Numeric settings are validated at startup: a typo such as RATE_LIMIT_MAX=abc must stop the process
 * instead of becoming NaN (which would silently disable the rate limiter or break every reservation).
 * Unset or empty variables fall back to the default.
 */
function intEnv(name: string, fallback: number, min: number, max: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw.trim() === '') return fallback;
  const parsed = z.coerce.number().int().min(min).max(max).safeParse(raw.trim());
  if (!parsed.success) throw new Error(`Invalid ${name}="${raw}": expected an integer from ${min} to ${max}.`);
  return parsed.data;
}

export const config = {
  port: intEnv('PORT', 8080, 1, 65_535),
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'ticket-maestro-local',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  production: process.env.NODE_ENV === 'production',
  authEmulator: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  firestoreEmulator: process.env.FIRESTORE_EMULATOR_HOST,
  emailMode: process.env.EMAIL_MODE ?? 'simulation',
  smtpHost: process.env.SMTP_HOST,
  smtpPort: intEnv('SMTP_PORT', 1025, 1, 65_535),
  smtpFrom: process.env.SMTP_FROM ?? 'tickets@ticketmaestro.local',
  failureInjectionEnabled: process.env.ENABLE_FAILURE_INJECTION === 'true' && process.env.NODE_ENV !== 'production',
  cloudTasksQueue: process.env.CLOUD_TASKS_QUEUE,
  cloudTasksLocation: process.env.CLOUD_TASKS_LOCATION,
  cloudTasksServiceAccount: process.env.CLOUD_TASKS_SERVICE_ACCOUNT,
  serviceBaseUrl: process.env.SERVICE_BASE_URL?.replace(/\/$/, ''),
  tasksEnabled: Boolean(process.env.CLOUD_TASKS_QUEUE && process.env.CLOUD_TASKS_LOCATION && process.env.CLOUD_TASKS_SERVICE_ACCOUNT && process.env.SERVICE_BASE_URL),
  emailWorkerServiceAccount: process.env.EMAIL_WORKER_SERVICE_ACCOUNT,
  /** Requests per IP per 15 minutes on /api. 0 disables the limiter (refused in production). */
  rateLimitMax: intEnv('RATE_LIMIT_MAX', 2000, 0, 1_000_000),
  /** Prometheus-style /metrics endpoint; always on outside production. */
  metricsEnabled: process.env.NODE_ENV !== 'production' || process.env.METRICS_ENABLED === 'true',
  /** How long an unpaid reservation holds its tickets/seats (1 minute – 1 hour). */
  reservationHoldMs: intEnv('RESERVATION_HOLD_SECONDS', RESERVATION_HOLD_MS / 1000, 60, 3600) * 1000
};

if (config.production && config.rateLimitMax === 0) throw new Error('RATE_LIMIT_MAX=0 (no rate limit) is only allowed outside production.');
if (config.production && (config.authEmulator || config.firestoreEmulator)) {
  throw new Error('Firebase emulators must not be enabled in production.');
}
