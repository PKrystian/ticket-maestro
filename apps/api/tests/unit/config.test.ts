import { afterEach, describe, expect, it, vi } from 'vitest';

const saved = { ...process.env };
afterEach(() => { process.env = { ...saved }; vi.resetModules(); });
async function loadConfig(env: Record<string, string | undefined>) {
  vi.resetModules();
  process.env = { ...saved, NODE_ENV: 'test', FIREBASE_AUTH_EMULATOR_HOST: '', FIRESTORE_EMULATOR_HOST: '', ...env };
  return (await import('../../src/config.js')).config;
}

describe('runtime configuration validation', () => {
  it('uses defaults when numeric variables are unset or empty', async () => {
    const config = await loadConfig({ RATE_LIMIT_MAX: '', RESERVATION_HOLD_SECONDS: undefined });
    expect(config.rateLimitMax).toBe(2000);
    expect(config.reservationHoldMs).toBe(600_000);
  });
  it('accepts valid integers', async () => {
    const config = await loadConfig({ RATE_LIMIT_MAX: '0', RESERVATION_HOLD_SECONDS: '120' });
    expect(config.rateLimitMax).toBe(0);
    expect(config.reservationHoldMs).toBe(120_000);
  });
  it('refuses to start with a malformed value instead of silently turning it into NaN', async () => {
    await expect(loadConfig({ RATE_LIMIT_MAX: 'abc' })).rejects.toThrow(/Invalid RATE_LIMIT_MAX/);
    await expect(loadConfig({ RATE_LIMIT_MAX: '-5' })).rejects.toThrow(/Invalid RATE_LIMIT_MAX/);
    await expect(loadConfig({ RESERVATION_HOLD_SECONDS: 'ten' })).rejects.toThrow(/Invalid RESERVATION_HOLD_SECONDS/);
    await expect(loadConfig({ RESERVATION_HOLD_SECONDS: '0' })).rejects.toThrow(/Invalid RESERVATION_HOLD_SECONDS/);
    await expect(loadConfig({ PORT: '80a' })).rejects.toThrow(/Invalid PORT/);
  });
  it('never allows the rate limiter to be disabled in production', async () => {
    await expect(loadConfig({ NODE_ENV: 'production', RATE_LIMIT_MAX: '0' })).rejects.toThrow(/only allowed outside production/);
  });
});
