import { RESERVATION_HOLD_MS } from '@ticket-maestro/shared';

export const config = {
  port: Number(process.env.PORT ?? 8080),
  projectId: process.env.FIREBASE_PROJECT_ID ?? 'ticket-maestro-local',
  webOrigin: process.env.WEB_ORIGIN ?? 'http://localhost:5173',
  production: process.env.NODE_ENV === 'production',
  authEmulator: process.env.FIREBASE_AUTH_EMULATOR_HOST,
  firestoreEmulator: process.env.FIRESTORE_EMULATOR_HOST,
  emailMode: process.env.EMAIL_MODE ?? 'simulation',
  smtpHost: process.env.SMTP_HOST,
  smtpPort: Number(process.env.SMTP_PORT ?? 1025),
  smtpFrom: process.env.SMTP_FROM ?? 'tickets@ticketmaestro.local',
  failureInjectionEnabled: process.env.ENABLE_FAILURE_INJECTION === 'true' && process.env.NODE_ENV !== 'production',
  cloudTasksQueue: process.env.CLOUD_TASKS_QUEUE,
  cloudTasksLocation: process.env.CLOUD_TASKS_LOCATION,
  cloudTasksServiceAccount: process.env.CLOUD_TASKS_SERVICE_ACCOUNT,
  serviceBaseUrl: process.env.SERVICE_BASE_URL?.replace(/\/$/, ''),
  tasksEnabled: Boolean(process.env.CLOUD_TASKS_QUEUE && process.env.CLOUD_TASKS_LOCATION && process.env.CLOUD_TASKS_SERVICE_ACCOUNT && process.env.SERVICE_BASE_URL),
  emailWorkerServiceAccount: process.env.EMAIL_WORKER_SERVICE_ACCOUNT,
  /** Interval of the in-process sweeper that releases expired unpaid reservations; 0 disables it. */
  /** Requests per IP per 15 minutes on /api. 0 disables the limiter (refused in production). */
  rateLimitMax: Number(process.env.RATE_LIMIT_MAX ?? 2000),
  /** Prometheus-style /metrics endpoint; always on outside production. */
  metricsEnabled: process.env.NODE_ENV !== 'production' || process.env.METRICS_ENABLED === 'true',
  /** How long an unpaid reservation holds its tickets/seats. */
  reservationHoldMs: process.env.RESERVATION_HOLD_SECONDS ? Number(process.env.RESERVATION_HOLD_SECONDS) * 1000 : RESERVATION_HOLD_MS,
  reservationSweepMs: Number(process.env.RESERVATION_SWEEP_MS ?? 30_000)
};

if (config.production && config.rateLimitMax <= 0) throw new Error('RATE_LIMIT_MAX=0 (no rate limit) is only allowed outside production.');
if (config.production && (config.authEmulator || config.firestoreEmulator)) {
  throw new Error('Firebase emulators must not be enabled in production.');
}
