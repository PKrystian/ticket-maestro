import { beforeAll, afterAll, describe, expect, it } from 'vitest';
import type { Express } from 'express';
import type { SeatMap } from '@ticket-maestro/shared';
import { FieldPath } from 'firebase-admin/firestore';

const authHost = process.env.FIREBASE_AUTH_EMULATOR_HOST;
const firestoreHost = process.env.FIRESTORE_EMULATOR_HOST;
const enabled = Boolean(authHost && firestoreHost);
let app: Express;
let db: typeof import('../../src/firebase.js').db;
let request: typeof import('supertest').default;
const runId = `seats-${Date.now()}`;
const fixtures: string[] = [];
const seatMap: SeatMap = { stageLabel: 'SCENA', sections: [{ id: 'P', name: 'Parter', rows: 2, seatsPerRow: 10, tier: 0 }, { id: 'B', name: 'Balkon', rows: 1, seatsPerRow: 10, tier: 1 }] };

async function createToken(number: number) {
  const response = await fetch(`http://${authHost}/identitytoolkit.googleapis.com/v1/accounts:signUp?key=fake-api-key`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: `${runId}-${number}@ticketmaestro.local`, password: 'TicketMaestro123!', returnSecureToken: true })
  });
  if (!response.ok) throw new Error(`Auth emulator signup failed: ${response.status} ${await response.text()}`);
  const body = await response.json() as { localId: string; idToken: string; email: string };
  await db.collection('users').doc(body.localId).set({ uid: body.localId, email: body.email, role: 'USER' });
  return body.idToken;
}

// Contended transactions wait on emulator locks, so race scenarios get a generous timeout.
const RACE_TIMEOUT = 60_000;

describe.skipIf(!enabled)('numbered seating integration (requires local Firebase emulators)', () => {
  const tokens: string[] = [];
  beforeAll(async () => {
    process.env.EMAIL_MODE = 'simulation';
    ({ db } = await import('../../src/firebase.js'));
    ({ app } = await import('../../src/app.js'));
    request = (await import('supertest')).default;
    tokens.push(...await Promise.all(Array.from({ length: 12 }, (_, index) => createToken(index))));
  }, 120_000);

  afterAll(async () => {
    if (!enabled) return;
    for (const fixtureId of fixtures) {
      const [reservations, keys, locks] = await Promise.all([
        db.collection('reservations').where('eventId', '==', fixtureId).get(),
        db.collection('idempotencyKeys').where('eventId', '==', fixtureId).get(),
        db.collection('events').doc(fixtureId).collection('seats').get()
      ]);
      const batch = db.batch();
      for (const row of reservations.docs) {
        const tickets = await db.collection('tickets').where('reservationId', '==', row.id).get();
        for (const ticket of tickets.docs) batch.delete(ticket.ref);
        batch.delete(row.ref); batch.delete(db.collection('emailJobs').doc(row.id));
      }
      for (const doc of [...keys.docs, ...locks.docs]) batch.delete(doc.ref);
      batch.delete(db.collection('events').doc(fixtureId).collection('seatState').doc('current'));
      batch.delete(db.collection('events').doc(fixtureId));
      await batch.commit();
    }
  });

  async function seatedEvent(name: string, map: SeatMap | null = seatMap) {
    const id = `${runId}-${name}`;
    fixtures.push(id);
    const capacity = map ? map.sections.reduce((sum, section) => sum + section.rows * section.seatsPerRow, 0) : 10;
    await db.collection('events').doc(id).set({ id, title: `Seat fixture ${name}`, titleNormalized: `seat fixture ${name}`, description: 'Numbered seating integration fixture.', category: 'Test', date: new Date(Date.now() + 86_400_000).toISOString(), location: 'Local emulator', imageUrl: '', capacity, available: capacity, reserved: 0, ...(map ? { seatMap: map } : {}), status: 'PUBLISHED', managerId: 'manager', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
    return id;
  }
  const book = (eventId: string, token: string, key: string, body: object) => request(app).post(`/api/events/${eventId}/reservations`).set('authorization', `Bearer ${token}`).set('idempotency-key', key).send(body);
  const seatsOf = async (eventId: string) => (await request(app).get(`/api/events/${eventId}/seats`)).body as { taken: string[]; available: number; capacity: number };
  const counter = async (eventId: string) => { const doc = await db.collection('events').doc(eventId).get(); return { available: Number(doc.get('available')), reserved: Number(doc.get('reserved')) }; };
  async function expireNow(reservationId: string) {
    const past = new Date(Date.now() - 1000).toISOString();
    const reservation = await db.collection('reservations').doc(reservationId).get();
    await reservation.ref.update({ expiresAt: past });
    const state = seatState(String(reservation.get('eventId')));
    for (const seat of (reservation.get('seats') ?? []) as string[]) await state.update(new FieldPath('seats', seat, 'e'), past);
  }
  /** All seat locks of an event live in one document. */
  const seatState = (eventId: string) => db.collection('events').doc(eventId).collection('seatState').doc('current');
  const locksOf = async (eventId: string) => ((await seatState(eventId).get()).get('seats') ?? {}) as Record<string, { r: string; s: string; e?: string }>;

  it('serves the hall plan, validates seat requests and holds the chosen seats with the counter', async () => {
    const id = await seatedEvent('basic');
    const plan = await request(app).get(`/api/events/${id}/seats`);
    expect(plan.status).toBe(200);
    expect(plan.body.seatMap.sections).toHaveLength(2);
    expect(plan.body.taken).toEqual([]);
    expect(plan.body.available).toBe(30);

    expect((await book(id, tokens[0]!, 'qty', { quantity: 1 })).body.error).toBe('SEATS_REQUIRED');
    const invalid = await book(id, tokens[0]!, 'invalid', { seats: ['P-3-1'] });
    expect(invalid.status).toBe(400); expect(invalid.body.error).toBe('INVALID_SEATS'); expect(invalid.body.details.seats).toEqual(['P-3-1']);

    const booked = await book(id, tokens[0]!, 'pair', { seats: ['B-1-2', 'P-1-5'] });
    expect(booked.status).toBe(201);
    expect(booked.body.reservation.seats).toEqual(['P-1-5', 'B-1-2']);
    expect(booked.body.reservation.seatLabels).toEqual(['Parter, rząd 1, miejsce 5', 'Balkon, rząd 1, miejsce 2']);
    expect(booked.body.reservation.expiresAt > new Date().toISOString()).toBe(true);
    const replay = await book(id, tokens[0]!, 'pair', { seats: ['P-1-5', 'B-1-2'] });
    expect(replay.status).toBe(200); expect(replay.body.reservation.id).toBe(booked.body.reservation.id);
    expect((await book(id, tokens[0]!, 'pair', { seats: ['P-1-6'] })).body.error).toBe('IDEMPOTENCY_CONFLICT');

    expect((await seatsOf(id)).taken.sort()).toEqual(['B-1-2', 'P-1-5']);
    expect(await counter(id)).toEqual({ available: 28, reserved: 2 });

    const taken = await book(id, tokens[1]!, 'overlap', { seats: ['P-1-4', 'P-1-5'] });
    expect(taken.status).toBe(409); expect(taken.body.error).toBe('SEATS_TAKEN'); expect(taken.body.details.seats).toEqual(['P-1-5']);
    expect(taken.body.message).toContain('Parter, rząd 1, miejsce 5');
    expect(await counter(id)).toEqual({ available: 28, reserved: 2 });

    const ga = await seatedEvent('ga', null);
    expect((await book(ga, tokens[0]!, 'ga-seat', { seats: ['P-1-1'] })).body.error).toBe('SEATS_NOT_SUPPORTED');
    expect((await request(app).get(`/api/events/${ga}/seats`)).status).toBe(404);
  }, RACE_TIMEOUT);

  it('lets exactly one of many simultaneous users hold the same seat', async () => {
    const id = await seatedEvent('race');
    const attempts = await Promise.all(tokens.map((token, index) => book(id, token, `race-${index}`, { seats: ['P-1-1'] })));
    expect(attempts.filter(response => response.status === 201)).toHaveLength(1);
    const conflicts = attempts.filter(response => response.status === 409);
    expect(conflicts).toHaveLength(tokens.length - 1);
    expect(conflicts.every(response => response.body.error === 'SEATS_TAKEN')).toBe(true);
    expect((await seatsOf(id)).taken).toEqual(['P-1-1']);
    expect(await counter(id)).toEqual({ available: 29, reserved: 1 });
    expect((await db.collection('reservations').where('eventId', '==', id).where('status', '==', 'PENDING_PAYMENT').get()).size).toBe(1);
  }, RACE_TIMEOUT);

  it('never gives one seat to two reservations when users race for overlapping multi-seat selections', async () => {
    const id = await seatedEvent('overlap');
    // Each user wants two adjacent seats from a pool of six, so neighbours always overlap.
    const attempts = await Promise.all(tokens.map((token, index) => {
      const first = (index % 5) + 1;
      return book(id, token, `overlap-${index}`, { seats: [`P-2-${first}`, `P-2-${first + 1}`] });
    }));
    expect(attempts.every(response => response.status === 201 || (response.status === 409 && response.body.error === 'SEATS_TAKEN'))).toBe(true);
    const winners = attempts.filter(response => response.status === 201).map(response => response.body.reservation.seats as string[]);
    expect(winners.length).toBeGreaterThanOrEqual(1);
    const allSeats = winners.flat();
    expect(new Set(allSeats).size).toBe(allSeats.length);
    const plan = await seatsOf(id);
    expect(plan.taken.sort()).toEqual([...allSeats].sort());
    expect(await counter(id)).toEqual({ available: 30 - allSeats.length, reserved: allSeats.length });
    const locks = await locksOf(id);
    expect(Object.keys(locks).sort()).toEqual([...allSeats].sort());
  }, RACE_TIMEOUT);

  it('releases seats on cancellation and on failed checkout, and sells them on checkout', async () => {
    const id = await seatedEvent('lifecycle');
    const first = await book(id, tokens[0]!, 'life-1', { seats: ['P-1-1', 'P-1-2'] });
    expect((await request(app).post(`/api/reservations/${first.body.reservation.id}/cancel`).set('authorization', `Bearer ${tokens[0]!}`)).status).toBe(200);
    expect((await seatsOf(id)).taken).toEqual([]);
    expect(await counter(id)).toEqual({ available: 30, reserved: 0 });

    const second = await book(id, tokens[1]!, 'life-2', { seats: ['P-1-1'] });
    expect(second.status).toBe(201);
    const failed = await request(app).post(`/api/reservations/${second.body.reservation.id}/checkout`).set('authorization', `Bearer ${tokens[1]!}`).send({ simulateFailure: true });
    expect(failed.status).toBe(402);
    expect((await seatsOf(id)).taken).toEqual([]);

    const third = await book(id, tokens[2]!, 'life-3', { seats: ['P-1-1', 'B-1-10'] });
    const purchase = await request(app).post(`/api/reservations/${third.body.reservation.id}/checkout`).set('authorization', `Bearer ${tokens[2]!}`).send({});
    expect(purchase.status).toBe(200);
    const tickets = await request(app).get(`/api/reservations/${third.body.reservation.id}/tickets`).set('authorization', `Bearer ${tokens[2]!}`);
    expect(tickets.body.map((ticket: { seat: string }) => ticket.seat).sort()).toEqual(['B-1-10', 'P-1-1']);
    expect(tickets.body.every((ticket: { seatLabel?: string }) => Boolean(ticket.seatLabel))).toBe(true);
    const lock = (await locksOf(id))['P-1-1']!;
    expect(lock.s).toBe('SOLD'); expect(lock.e).toBeUndefined(); expect(lock.r).toBe(third.body.reservation.id);
    expect((await book(id, tokens[3]!, 'life-4', { seats: ['P-1-1'] })).body.error).toBe('SEATS_TAKEN');

    expect((await request(app).post(`/api/reservations/${third.body.reservation.id}/cancel`).set('authorization', `Bearer ${tokens[2]!}`)).status).toBe(200);
    expect((await seatsOf(id)).taken).toEqual([]);
    expect(await counter(id)).toEqual({ available: 30, reserved: 0 });
  }, RACE_TIMEOUT);

  it('hands an expired hold to the next user exactly once and rejects late checkout', async () => {
    const id = await seatedEvent('expiry');
    const stale = await book(id, tokens[0]!, 'stale', { seats: ['P-1-1', 'P-1-2'] });
    await expireNow(stale.body.reservation.id);
    expect((await seatsOf(id)).taken).toEqual([]);

    const attempts = await Promise.all(tokens.slice(1, 6).map((token, index) => book(id, token, `takeover-${index}`, { seats: ['P-1-1'] })));
    expect(attempts.filter(response => response.status === 201)).toHaveLength(1);
    expect((await db.collection('reservations').doc(stale.body.reservation.id).get()).get('status')).toBe('EXPIRED');
    // The stale hold released two seats; the winner took one.
    expect(await counter(id)).toEqual({ available: 29, reserved: 1 });
    expect((await seatsOf(id)).taken).toEqual(['P-1-1']);

    const late = await request(app).post(`/api/reservations/${stale.body.reservation.id}/checkout`).set('authorization', `Bearer ${tokens[0]!}`).send({});
    expect(late.status).toBe(409); expect(late.body.error).toBe('RESERVATION_EXPIRED');
    expect(await counter(id)).toEqual({ available: 29, reserved: 1 });
  }, RACE_TIMEOUT);

  it('releases expired holds on demand: in reserve(), on the availability check and in the reservation list', async () => {
    const ga = await seatedEvent('expire-ga', null);
    const first = await book(ga, tokens[0]!, 'exp-ga-1', { quantity: 3 });
    const second = await book(ga, tokens[1]!, 'exp-ga-2', { quantity: 5 });
    await book(ga, tokens[3]!, 'exp-ga-3', { quantity: 2 });
    expect(await counter(ga)).toEqual({ available: 0, reserved: 10 });
    await expireNow(first.body.reservation.id);

    // No background job: the next booking finds the pool short and releases the expired hold itself.
    const next = await book(ga, tokens[2]!, 'exp-ga-next', { quantity: 3 });
    expect(next.status).toBe(201);
    expect((await db.collection('reservations').doc(first.body.reservation.id).get()).get('status')).toBe('EXPIRED');
    expect(await counter(ga)).toEqual({ available: 0, reserved: 10 });

    // A nearly sold-out event releases expired holds when its availability is read, so it is not shown as sold out.
    await expireNow(second.body.reservation.id);
    const availability = await request(app).get(`/api/events/${ga}/availability`);
    expect(availability.body.available).toBe(5);
    expect((await db.collection('reservations').doc(second.body.reservation.id).get()).get('status')).toBe('EXPIRED');

    // Seated: the reservation list expires the hold and frees its seat in the seat-state document.
    const seated = await seatedEvent('expire-seated');
    const seatHold = await book(seated, tokens[0]!, 'exp-seat', { seats: ['B-1-1'] });
    await expireNow(seatHold.body.reservation.id);
    const list = await request(app).get('/api/reservations').set('authorization', `Bearer ${tokens[0]!}`);
    const statuses = new Map(list.body.map((row: { id: string; status: string }) => [row.id, row.status]));
    expect(statuses.get(seatHold.body.reservation.id)).toBe('EXPIRED');
    expect(statuses.get(first.body.reservation.id)).toBe('EXPIRED');
    expect(await counter(seated)).toEqual({ available: 30, reserved: 0 });
    expect(await locksOf(seated)).toEqual({});
    expect((await request(app).post(`/api/reservations/${seatHold.body.reservation.id}/cancel`).set('authorization', `Bearer ${tokens[0]!}`)).body.error).toBe('RESERVATION_EXPIRED');
  }, RACE_TIMEOUT);

  it('prices seats by section, keeps the total on the reservation and tickets, and reports sales to the organizer', async () => {
    const priced: SeatMap = { stageLabel: 'SCENA', sections: [{ id: 'P', name: 'Parter', rows: 2, seatsPerRow: 10, tier: 0, price: 12000 }, { id: 'B', name: 'Balkon', rows: 1, seatsPerRow: 10, tier: 1 }] };
    const id = await seatedEvent('prices', priced);
    await db.collection('events').doc(id).update({ price: 5000 });
    const booked = await book(id, tokens[4]!, 'priced', { seats: ['P-1-1', 'B-1-1'] });
    expect(booked.status).toBe(201);
    expect(booked.body.reservation.unitPrices).toEqual([12000, 5000]);
    expect(booked.body.reservation.totalPrice).toBe(17000);
    await request(app).post(`/api/reservations/${booked.body.reservation.id}/checkout`).set('authorization', `Bearer ${tokens[4]!}`).send({});
    const tickets = await request(app).get(`/api/reservations/${booked.body.reservation.id}/tickets`).set('authorization', `Bearer ${tokens[4]!}`);
    expect(tickets.body.map((ticket: { price: number }) => ticket.price).sort()).toEqual([12000, 5000].sort());
    await book(id, tokens[5]!, 'priced-pending', { seats: ['P-2-2'] });

    const manager = tokens[6]!;
    const managerUid = (await (await import('../../src/firebase.js')).auth.verifyIdToken(manager)).uid;
    expect((await request(app).get(`/api/manager/events/${id}/stats`).set('authorization', `Bearer ${manager}`)).status).toBe(403);
    await db.collection('users').doc(managerUid).update({ role: 'MANAGER' });
    expect((await request(app).get(`/api/manager/events/${id}/stats`).set('authorization', `Bearer ${manager}`)).status).toBe(403);
    await db.collection('events').doc(id).update({ managerId: managerUid });
    const stats = await request(app).get(`/api/manager/events/${id}/stats`).set('authorization', `Bearer ${manager}`);
    expect(stats.status).toBe(200);
    expect(stats.body.byStatus.CONFIRMED).toEqual({ reservations: 1, tickets: 2, revenue: 17000 });
    expect(stats.body.byStatus.PENDING_PAYMENT).toEqual({ reservations: 1, tickets: 1, revenue: 12000 });
    expect(stats.body.seats.sold.sort()).toEqual(['B-1-1', 'P-1-1']);
    expect(stats.body.seats.held).toEqual(['P-2-2']);
  }, RACE_TIMEOUT);

  it('explains a shortage with a correctly inflected message', async () => {
    const id = await seatedEvent('plural', null);
    await db.collection('events').doc(id).update({ available: 4, reserved: 6 });
    const response = await book(id, tokens[7]!, 'plural', { quantity: 5 });
    expect(response.status).toBe(409);
    expect(response.body.message).toBe('Pozostały tylko 4 bilety.');
  }, RACE_TIMEOUT);

  it('does not let an abandoned, expired hold block the organizer or inflate the stats', async () => {
    const manager = tokens[8]!;
    const managerUid = (await (await import('../../src/firebase.js')).auth.verifyIdToken(manager)).uid;
    await db.collection('users').doc(managerUid).update({ role: 'MANAGER' });
    const id = await seatedEvent('abandoned');
    await db.collection('events').doc(id).update({ managerId: managerUid });
    const hold = await book(id, tokens[9]!, 'abandoned', { seats: ['P-1-3', 'P-1-4'] });
    expect(hold.status).toBe(201);

    // While the hold is valid the event is protected.
    expect((await request(app).delete(`/api/events/${id}`).set('authorization', `Bearer ${manager}`)).status).toBe(409);
    await expireNow(hold.body.reservation.id);

    const stats = await request(app).get(`/api/manager/events/${id}/stats`).set('authorization', `Bearer ${manager}`);
    expect(stats.body.byStatus.PENDING_PAYMENT.reservations).toBe(0);
    expect(stats.body.byStatus.EXPIRED).toEqual({ reservations: 1, tickets: 2, revenue: 0 });
    expect(stats.body.seats.held).toEqual([]);
    expect(stats.body.available).toBe(30);

    // A second abandoned hold, expired, is released by the delete itself; the seat-state document goes too.
    const again = await book(id, tokens[10]!, 'abandoned-2', { seats: ['B-1-1'] });
    await expireNow(again.body.reservation.id);
    expect((await request(app).delete(`/api/events/${id}`).set('authorization', `Bearer ${manager}`)).status).toBe(204);
    expect((await db.collection('reservations').doc(again.body.reservation.id).get()).get('status')).toBe('EXPIRED');
    expect((await db.collection('events').doc(id).get()).exists).toBe(false);
    expect((await seatState(id).get()).exists).toBe(false);
  }, RACE_TIMEOUT);
});

