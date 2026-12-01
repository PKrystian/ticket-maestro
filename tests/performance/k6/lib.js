import http from 'k6/http';
import { check } from 'k6';
import { Counter } from 'k6/metrics';

export const BASE_URL = (__ENV.BASE_URL || 'http://localhost:8080').replace(/\/$/, '');
export const AUTH_EMULATOR_URL = (__ENV.AUTH_EMULATOR_URL || 'http://localhost:9099').replace(/\/$/, '');
export const REMOTE_ALLOWED = __ENV.ALLOW_REMOTE_LOAD_TESTS === 'true';
export const statusCounts = new Counter('response_status_count');
const localHost = /^(http:\/\/localhost(?::\d+)?|http:\/\/127\.0\.0\.1(?::\d+)?)$/i;

if (!localHost.test(BASE_URL) && !REMOTE_ALLOWED) throw new Error('Remote load testing is disabled. Set ALLOW_REMOTE_LOAD_TESTS=true only for your own deployment.');
if (!localHost.test(AUTH_EMULATOR_URL)) throw new Error('Load tests may authenticate only through the local Firebase Auth emulator. For remote tests, provide AUTH_TOKEN.');

export function record(response) {
  if (response) statusCounts.add(1, { status: String(response.status) });
  return response;
}
export function get(path, params = {}) { return record(http.get(`${BASE_URL}${path}`, params)); }
export function post(path, body, params = {}) { return record(http.post(`${BASE_URL}${path}`, JSON.stringify(body), { headers: { 'content-type': 'application/json', ...params.headers }, ...params })); }
export function put(path, body, params = {}) { return record(http.put(`${BASE_URL}${path}`, JSON.stringify(body), { headers: { 'content-type': 'application/json', ...params.headers }, ...params })); }
export function authToken(email = __ENV.USER_EMAIL, password = __ENV.USER_PASSWORD) {
  if (__ENV.AUTH_TOKEN) return __ENV.AUTH_TOKEN;
  if (!email || !password) throw new Error('Set AUTH_TOKEN or USER_EMAIL and USER_PASSWORD for authenticated scenarios.');
  const response = http.post(`${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, JSON.stringify({ email, password, returnSecureToken: true }), { headers: { 'content-type': 'application/json' }, timeout: '15s' });
  record(response);
  if (response.status !== 200) throw new Error(`Auth emulator sign-in failed with ${response.status}.`);
  return response.json('idToken');
}
export function bearer(token) { return { headers: { authorization: `Bearer ${token}` } }; }
export function responseCheck(response, name = 'request succeeded') { return check(response, { [name]: result => result.status >= 200 && result.status < 400 }); }
export function summary(name) {
  return data => ({ [`tests/performance/results/${name}.json`]: JSON.stringify(data, null, 2), stdout: `k6 ${name} summary written to tests/performance/results/${name}.json\n` });
}
/**
 * Reservation body for any event: `{ quantity }` for general admission, or `{ seats: [...] }` with
 * randomly chosen free seats for events with numbered seating. Returns null when nothing is free.
 */
export function reservationPayload(eventId, count = 1, params = {}) {
  const response = record(http.get(`${BASE_URL}/api/events/${eventId}/seats`, { ...params, responseCallback: http.expectedStatuses(200, 404) }));
  if (response.status === 404) return { quantity: count };
  if (response.status !== 200) return null;
  const taken = new Set(response.json('taken'));
  const free = [];
  for (const section of response.json('seatMap.sections')) {
    for (let row = 1; row <= section.rows; row++) for (let seat = 1; seat <= section.seatsPerRow; seat++) {
      const id = `${section.id}-${row}-${seat}`;
      if (!taken.has(id)) free.push(id);
    }
  }
  if (free.length < count) return null;
  const seats = [];
  while (seats.length < count) { const pick = free.splice(Math.floor(Math.random() * free.length), 1)[0]; seats.push(pick); }
  return { seats };
}
export const standardThresholds = { http_req_failed: ['rate<0.02'], http_req_duration: ['p(95)<500', 'p(99)<1000'] };
