import { check } from 'k6';
import { Counter } from 'k6/metrics';
import http from 'k6/http';
import { BASE_URL, AUTH_EMULATOR_URL, get, record, summary } from './lib.js';

// Seat-contention experiment (localhost only, guarded by lib.js). Every VU signs in as a distinct
// seeded user (`pnpm seed:load-users`) and tries to hold ONE seat from a small pool in row 1, so
// several users race for each seat. Exactly one holder per seat is the only correct outcome.
// Reset first: pnpm reset:seats
const succeeded = new Counter('seat_reservation_successes');
const conflicts = new Counter('seat_reservation_conflicts');
const unexpected = new Counter('seat_reservation_unexpected_responses');
const authFailures = new Counter('seat_auth_failures');
const users = Number(__ENV.VUS || 200);
const pool = Number(__ENV.SEAT_POOL || 20);
const eventId = __ENV.EVENT_ID || 'load-seat-event';
const expectedSuccesses = Math.min(users, pool);
export const options = {
  scenarios: { seats: { executor: 'per-vu-iterations', vus: users, iterations: 1, maxDuration: __ENV.MAX_DURATION || '10m' } },
  thresholds: {
    checks: ['rate>=1'], http_req_failed: ['rate<0.99'], http_req_duration: ['p(95)<10000'],
    seat_reservation_successes: [`count>=${expectedSuccesses}`, `count<=${expectedSuccesses}`],
    seat_reservation_conflicts: [`count>=${users - expectedSuccesses}`, `count<=${users - expectedSuccesses}`],
    seat_reservation_unexpected_responses: ['count<=0'], seat_auth_failures: ['count<=0']
  }
};
export function setup() {
  const seats = get(`/api/events/${eventId}/seats`);
  if (seats.status !== 200 || seats.json('taken').length !== 0) throw new Error('Reset the local seat fixture before running (pnpm reset:seats); no seat may be taken.');
  if (pool > Number(seats.json('seatMap.sections.0.seatsPerRow'))) throw new Error('SEAT_POOL must fit in the first row of the first section.');
  return { capacity: Number(seats.json('capacity')) };
}
export default function () {
  const suffix = String(__VU).padStart(4, '0');
  const signIn = record(http.post(`${AUTH_EMULATOR_URL}/identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=fake-api-key`, JSON.stringify({ email: `load-${suffix}@ticketmaestro.local`, password: __ENV.USER_PASSWORD || 'TicketMaestro123!', returnSecureToken: true }), { headers: { 'content-type': 'application/json' }, timeout: '30s' }));
  check(signIn, { 'distinct local user authenticated': result => result.status === 200 });
  if (signIn.status !== 200) { authFailures.add(1); return; }
  const seat = `A-1-${((__VU - 1) % pool) + 1}`;
  const booked = record(http.post(`${BASE_URL}/api/events/${eventId}/reservations`, JSON.stringify({ seats: [seat] }), { headers: { 'content-type': 'application/json', authorization: `Bearer ${signIn.json('idToken')}`, 'idempotency-key': `seats-${__VU}-${__ITER}` }, responseCallback: http.expectedStatuses(201, 409), timeout: '30s' }));
  if (booked.status === 201) succeeded.add(1); else if (booked.status === 409) conflicts.add(1); else unexpected.add(1);
  check(booked, { 'seat reservation is success or seat conflict': result => result.status === 201 || (result.status === 409 && ['SEATS_TAKEN', 'INSUFFICIENT_INVENTORY'].includes(result.json('error'))) });
}
export function teardown(data) {
  const seats = get(`/api/events/${eventId}/seats`);
  const availability = get(`/api/events/${eventId}/availability`);
  const taken = seats.json('taken');
  const counterHeld = data.capacity - Number(availability.json('available'));
  check(seats, {
    'each pool seat is held exactly once': () => taken.length === expectedSuccesses && new Set(taken).size === taken.length,
    'event counter matches seat locks': () => counterHeld === taken.length
  });
  console.log(`seat consistency: taken=${taken.length}, counterHeld=${counterHeld}; expected ${expectedSuccesses} holders.`);
}
export function handleSummary(data) { return summary(__ENV.SUMMARY_NAME || 'seats')(data); }
