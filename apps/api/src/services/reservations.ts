import { createHash, randomUUID } from 'node:crypto';
import { AggregateField, FieldValue, type DocumentData, type DocumentReference, type Transaction } from 'firebase-admin/firestore';
import { findSeat, remainingTicketsMessage, seatLabel, seatPrice, sortSeatIds, type EventStats, type ReservationInput, type ReservationStatus, type ReservationRecord, type SeatAvailability, type SeatMap, type TicketRecord } from '@ticket-maestro/shared';
import { db } from '../firebase.js';
import { ApiError } from '../errors.js';
import { config } from '../config.js';
import { enqueueEmailJob } from './email.js';
import { processEmailJob } from './emailJobs.js';
import { trackedTransaction } from '../metrics.js';

function asReservation(id: string, data: DocumentData): ReservationRecord { return { ...data, id } as ReservationRecord; }

function idempotencyDocId(uid: string, key: string) {
  return createHash('sha256').update(`${uid}:${key}`).digest('hex');
}

/**
 * Seat locks live in `events/{eventId}/seats/{seatId}` and exist only while a seat is held or sold.
 * A lock is written in the same transaction that reads and updates the event counter, so a seat can
 * never belong to two active reservations and the counter always matches the locks.
 */
export function seatRef(eventId: string, id: string) { return db.collection('events').doc(eventId).collection('seats').doc(id); }
const reservationRef = (id: string) => db.collection('reservations').doc(id);

interface SeatLock { eventId: string; reservationId: string; userId: string; status: 'HELD' | 'SOLD'; expiresAt?: string; updatedAt: string }

function seatIsActive(lock: DocumentData, nowIso: string): boolean {
  return lock.status === 'SOLD' || (lock.status === 'HELD' && String(lock.expiresAt ?? '') > nowIso);
}
export function isExpiredHold(reservation: Pick<ReservationRecord, 'status' | 'expiresAt'>, nowIso = new Date().toISOString()): boolean {
  return reservation.status === 'PENDING_PAYMENT' && Boolean(reservation.expiresAt) && reservation.expiresAt! <= nowIso;
}
function releasedInventory(event: DocumentData, quantity: number) {
  return { available: Math.min(Number(event.capacity), Number(event.available) + quantity), reserved: Math.max(0, Number(event.reserved) - quantity) };
}

interface SeatRelease { reservation: ReservationRecord; lockRefs: DocumentReference[] }
/** Transaction read phase: find the seat locks still owned by a reservation. */
async function readSeatRelease(tx: Transaction, reservation: ReservationRecord): Promise<SeatRelease> {
  const docs = await Promise.all((reservation.seats ?? []).map(id => tx.get(seatRef(reservation.eventId, id))));
  return { reservation, lockRefs: docs.filter(doc => doc.exists && doc.get('reservationId') === reservation.id).map(doc => doc.ref) };
}
/** Transaction write phase: drop the locks (except those being re-locked) and update the reservation. */
function writeSeatRelease(tx: Transaction, release: SeatRelease, update: Partial<ReservationRecord>, keep: ReadonlySet<string> = new Set()) {
  for (const ref of release.lockRefs) if (!keep.has(ref.id)) tx.delete(ref);
  tx.update(reservationRef(release.reservation.id), update);
}

function sameSeats(left: readonly string[] | undefined, right: readonly string[] | undefined) {
  const a = [...(left ?? [])].sort(); const b = [...(right ?? [])].sort();
  return a.length === b.length && a.every((value, index) => value === b[index]);
}

export async function reserve(eventId: string, user: { uid: string; email: string }, input: ReservationInput, key: string): Promise<{ reservation: ReservationRecord; replayed: boolean }> {
  if (!key || key.length > 160) throw new ApiError(400, 'Wymagany jest poprawny klucz idempotencji.', 'INVALID_IDEMPOTENCY_KEY');
  const requestedSeats = 'seats' in input ? input.seats : null;
  const quantity = requestedSeats ? requestedSeats.length : (input as { quantity: number }).quantity;
  const eventRef = db.collection('events').doc(eventId);
  const newReservationRef = db.collection('reservations').doc();
  const keyRef = db.collection('idempotencyKeys').doc(idempotencyDocId(user.uid, key));
  return trackedTransaction('reserve', async tx => {
    const [keyDoc, eventDoc] = await Promise.all([tx.get(keyRef), tx.get(eventRef)]);
    if (keyDoc.exists) {
      const existing = await tx.get(reservationRef(String(keyDoc.get('reservationId'))));
      if (!existing.exists) throw new ApiError(500, 'Nie można odtworzyć wcześniejszej rezerwacji.', 'IDEMPOTENCY_RECORD_MISSING');
      const record = asReservation(existing.id, existing.data()!);
      if (record.eventId !== eventId || record.quantity !== quantity || !sameSeats(record.seats, requestedSeats ?? undefined)) throw new ApiError(409, 'Ten klucz został już użyty dla innych danych.', 'IDEMPOTENCY_CONFLICT');
      return { reservation: record, replayed: true };
    }
    if (!eventDoc.exists) throw new ApiError(404, 'Nie znaleziono wydarzenia.', 'NOT_FOUND');
    const event = eventDoc.data()!;
    if (event.status !== 'PUBLISHED') throw new ApiError(409, 'To wydarzenie nie przyjmuje rezerwacji.', 'EVENT_UNAVAILABLE');
    if (new Date(String(event.date)).getTime() < Date.now()) throw new ApiError(409, 'Wydarzenie już się odbyło.', 'EVENT_PAST');
    const seatMap = event.seatMap as SeatMap | undefined;
    if (seatMap && !requestedSeats) throw new ApiError(400, 'To wydarzenie ma miejsca numerowane — wybierz miejsca na planie sali.', 'SEATS_REQUIRED');
    if (!seatMap && requestedSeats) throw new ApiError(400, 'To wydarzenie nie ma miejsc numerowanych.', 'SEATS_NOT_SUPPORTED');

    const nowMs = Date.now(); const now = new Date(nowMs).toISOString();
    let available = Number(event.available);
    let reserved = Number(event.reserved);
    let seats: string[] | undefined;
    const takeovers: SeatRelease[] = [];
    if (seatMap && requestedSeats) {
      const invalid = requestedSeats.filter(id => !findSeat(seatMap, id));
      if (invalid.length) throw new ApiError(400, 'Wybrane miejsca nie istnieją na planie sali.', 'INVALID_SEATS', { seats: invalid });
      seats = sortSeatIds(seatMap, requestedSeats);
      const locks = await Promise.all(seats.map(id => tx.get(seatRef(eventId, id))));
      const taken: string[] = []; const staleOwners = new Set<string>();
      for (const lock of locks) {
        if (!lock.exists) continue;
        if (seatIsActive(lock.data()!, now)) taken.push(lock.id); else staleOwners.add(String(lock.get('reservationId')));
      }
      if (taken.length) {
        const labels = taken.map(id => seatLabel(seatMap, id)).join('; ');
        throw new ApiError(409, taken.length === 1 ? `Miejsce ${labels} zostało już zajęte. Wybierz inne.` : `Te miejsca zostały już zajęte: ${labels}. Wybierz inne.`, 'SEATS_TAKEN', { seats: taken });
      }
      // A lock left by an expired, unpaid reservation is taken over: that reservation expires in this transaction.
      const owners = await Promise.all([...staleOwners].map(id => tx.get(reservationRef(id))));
      for (const owner of owners) {
        if (!owner.exists) continue;
        const record = asReservation(owner.id, owner.data()!);
        if (record.eventId === eventId && isExpiredHold(record, now)) takeovers.push(await readSeatRelease(tx, record));
      }
      for (const takeover of takeovers) { available += takeover.reservation.quantity; reserved -= takeover.reservation.quantity; }
      available = Math.min(Number(event.capacity), available); reserved = Math.max(0, reserved);
    }
    if (available < quantity) throw new ApiError(409, remainingTicketsMessage(available), 'INSUFFICIENT_INVENTORY');

    const expiresAt = new Date(nowMs + config.reservationHoldMs).toISOString();
    const eventPrice = Number(event.price ?? 0);
    const unitPrices = seats ? seats.map(id => seatPrice(seatMap, id, eventPrice)) : Array.from({ length: quantity }, () => eventPrice);
    const reservation: ReservationRecord = {
      id: newReservationRef.id, eventId, eventTitle: String(event.title), eventDate: String(event.date),
      userId: user.uid, email: user.email, quantity, status: 'PENDING_PAYMENT', ticketIds: [],
      emailStatus: 'NOT_REQUESTED', idempotencyKey: key, expiresAt, createdAt: now, updatedAt: now,
      unitPrices, totalPrice: unitPrices.reduce((sum, price) => sum + price, 0),
      ...(seats && seatMap ? { seats, seatLabels: seats.map(id => seatLabel(seatMap, id)) } : {})
    };
    const relocked = new Set(seats ?? []);
    for (const takeover of takeovers) writeSeatRelease(tx, takeover, { status: 'EXPIRED', updatedAt: now }, relocked);
    tx.update(eventRef, { available: available - quantity, reserved: reserved + quantity, updatedAt: now });
    for (const id of seats ?? []) {
      const lock: SeatLock = { eventId, reservationId: reservation.id, userId: user.uid, status: 'HELD', expiresAt, updatedAt: now };
      tx.set(seatRef(eventId, id), lock);
    }
    tx.create(newReservationRef, reservation);
    tx.create(keyRef, { userId: user.uid, reservationId: reservation.id, eventId, quantity, ...(seats ? { seats } : {}), createdAt: now });
    return { reservation, replayed: false };
  });
}

export async function getSeatAvailability(eventId: string): Promise<SeatAvailability> {
  const eventDoc = await db.collection('events').doc(eventId).get();
  if (!eventDoc.exists || eventDoc.get('status') !== 'PUBLISHED') throw new ApiError(404, 'Nie znaleziono wydarzenia.', 'NOT_FOUND');
  const seatMap = eventDoc.get('seatMap') as SeatMap | undefined;
  if (!seatMap) throw new ApiError(404, 'To wydarzenie nie ma planu sali.', 'SEAT_MAP_NOT_FOUND');
  const now = new Date().toISOString();
  const locks = await eventDoc.ref.collection('seats').select('status', 'expiresAt').get();
  const taken = locks.docs.filter(lock => seatIsActive(lock.data(), now)).map(lock => lock.id);
  const capacity = Number(eventDoc.get('capacity'));
  return { eventId, seatMap, taken, available: Math.max(0, capacity - taken.length), capacity, checkedAt: now };
}

/** Releases one unpaid reservation whose hold has expired. Returns false when there was nothing to release. */
export async function expireReservation(id: string): Promise<boolean> {
  return trackedTransaction('expire', async tx => {
    const doc = await tx.get(reservationRef(id));
    if (!doc.exists) return false;
    const current = asReservation(doc.id, doc.data()!);
    const now = new Date().toISOString();
    if (!isExpiredHold(current, now)) return false;
    const eventRef = db.collection('events').doc(current.eventId);
    const [eventDoc, release] = await Promise.all([tx.get(eventRef), readSeatRelease(tx, current)]);
    if (eventDoc.exists) tx.update(eventRef, { ...releasedInventory(eventDoc.data()!, current.quantity), updatedAt: now });
    writeSeatRelease(tx, release, { status: 'EXPIRED', updatedAt: now });
    return true;
  });
}

/** Sweeps expired unpaid reservations so ticket-pool events get their counter back without a new booking. */
export async function expireStaleReservations(limit = 100): Promise<number> {
  const now = new Date().toISOString();
  const stale = await db.collection('reservations').where('status', '==', 'PENDING_PAYMENT').where('expiresAt', '<=', now).orderBy('expiresAt', 'asc').limit(limit).get();
  const results = await Promise.all(stale.docs.map(doc => expireReservation(doc.id).catch(() => false)));
  return results.filter(Boolean).length;
}

export async function listReservations(userId: string): Promise<ReservationRecord[]> {
  const result = await db.collection('reservations').where('userId', '==', userId).orderBy('createdAt', 'desc').limit(100).get();
  const now = new Date().toISOString();
  const records = result.docs.map(doc => asReservation(doc.id, doc.data()));
  const expired = records.filter(record => isExpiredHold(record, now));
  if (expired.length) await Promise.all(expired.map(record => expireReservation(record.id)));
  return records.map(record => isExpiredHold(record, now) ? { ...record, status: 'EXPIRED' as const, updatedAt: now } : record);
}

export async function checkout(id: string, userId: string, forceFailure = false): Promise<{ reservation: ReservationRecord; failed: boolean }> {
  const ref = reservationRef(id);
  const result = await trackedTransaction('checkout', async tx => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new ApiError(404, 'Nie znaleziono rezerwacji.', 'NOT_FOUND');
    const current = asReservation(doc.id, doc.data()!);
    if (current.userId !== userId) throw new ApiError(403, 'To nie jest Twoja rezerwacja.', 'FORBIDDEN');
    if (current.status === 'CONFIRMED') return { reservation: current, failed: false, expired: false };
    if (current.status === 'EXPIRED') return { reservation: current, failed: false, expired: true };
    if (current.status !== 'PENDING_PAYMENT') throw new ApiError(409, 'Ta rezerwacja nie oczekuje na płatność.', 'CHECKOUT_NOT_AVAILABLE');
    const now = new Date().toISOString();
    const eventRef = db.collection('events').doc(current.eventId);
    if (forceFailure || isExpiredHold(current, now)) {
      const [eventDoc, release] = await Promise.all([tx.get(eventRef), readSeatRelease(tx, current)]);
      if (!eventDoc.exists) throw new ApiError(500, 'Nie można zwolnić biletów rezerwacji.', 'EVENT_MISSING');
      tx.update(eventRef, { ...releasedInventory(eventDoc.data()!, current.quantity), updatedAt: now });
      const status = isExpiredHold(current, now) ? 'EXPIRED' as const : 'PAYMENT_FAILED' as const;
      writeSeatRelease(tx, release, { status, updatedAt: now });
      return { reservation: { ...current, status, updatedAt: now }, failed: status === 'PAYMENT_FAILED', expired: status === 'EXPIRED' };
    }
    const seats = current.seats ?? [];
    const locks = await Promise.all(seats.map(seat => tx.get(seatRef(current.eventId, seat))));
    if (locks.some(lock => !lock.exists || lock.get('reservationId') !== id)) throw new ApiError(409, 'Wybrane miejsca nie są już zarezerwowane dla Ciebie. Wybierz je ponownie.', 'SEATS_LOST');
    for (const lock of locks) tx.update(lock.ref, { status: 'SOLD', expiresAt: FieldValue.delete(), updatedAt: now });
    const tickets: TicketRecord[] = Array.from({ length: current.quantity }, (_, index) => ({
      id: randomUUID(), reservationId: id, eventId: current.eventId, ownerId: current.userId,
      code: `TM-${randomUUID().replaceAll('-', '').slice(0, 12).toUpperCase()}`, createdAt: now,
      ...(current.unitPrices?.[index] !== undefined ? { price: current.unitPrices[index] } : {}),
      ...(seats[index] ? { seat: seats[index], seatLabel: current.seatLabels?.[index] ?? seatLabel(undefined, seats[index]) } : {})
    }));
    for (const ticket of tickets) tx.create(db.collection('tickets').doc(ticket.id), ticket);
    const confirmed: ReservationRecord = { ...current, status: 'CONFIRMED', ticketIds: tickets.map(ticket => ticket.id), emailStatus: 'QUEUED', updatedAt: now };
    tx.update(ref, { status: confirmed.status, ticketIds: confirmed.ticketIds, updatedAt: confirmed.updatedAt });
    tx.update(ref, { emailStatus: confirmed.emailStatus });
    tx.create(db.collection('emailJobs').doc(id), { reservationId: id, status: 'QUEUED', attempts: 0, retryVersion: 0, nextAttemptAt: now, createdAt: now, updatedAt: now });
    return { reservation: confirmed, failed: false, expired: false };
  });

  if (result.expired) throw new ApiError(409, 'Czas na dokończenie zakupu minął i miejsca wróciły do puli. Zarezerwuj je ponownie.', 'RESERVATION_EXPIRED');
  if (result.failed) return { reservation: result.reservation, failed: true };
  if (result.reservation.status === 'CONFIRMED' && result.reservation.emailStatus === 'QUEUED') {
    const job = await db.collection('emailJobs').doc(id).get();
    try { await enqueueEmailJob(id, Number(job.get('retryVersion') ?? 0)); }
    catch (error) { console.error(JSON.stringify({ level: 'error', message: 'Cloud Tasks dispatch failed; outbox remains retryable', reservationId: id, error: error instanceof Error ? error.message : 'unknown' })); }
  }
  return result;
}

export async function cancelReservation(id: string, userId: string): Promise<ReservationRecord> {
  const ref = db.collection('reservations').doc(id);
  return trackedTransaction('cancel', async tx => {
    const doc = await tx.get(ref);
    if (!doc.exists) throw new ApiError(404, 'Nie znaleziono rezerwacji.', 'NOT_FOUND');
    const current = asReservation(doc.id, doc.data()!);
    if (current.userId !== userId) throw new ApiError(403, 'Możesz anulować tylko własne rezerwacje.', 'FORBIDDEN');
    if (current.status === 'CANCELLED') return current;
    if (current.status === 'EXPIRED') throw new ApiError(409, 'Ta rezerwacja wygasła — miejsca zostały już zwolnione.', 'RESERVATION_EXPIRED');
    if (!['PENDING_PAYMENT', 'CONFIRMED'].includes(current.status)) throw new ApiError(409, 'Ta rezerwacja nie może zostać anulowana.', 'CANCELLATION_NOT_AVAILABLE');
    if (new Date(current.eventDate).getTime() <= Date.now()) throw new ApiError(409, 'Nie można anulować rezerwacji po rozpoczęciu wydarzenia.', 'EVENT_PAST');
    const eventRef = db.collection('events').doc(current.eventId);
    const emailJobRef = db.collection('emailJobs').doc(id);
    const [eventDoc, emailJobDoc, release, ...ticketDocs] = await Promise.all([tx.get(eventRef), tx.get(emailJobRef), readSeatRelease(tx, current), ...current.ticketIds.map(ticketId => tx.get(db.collection('tickets').doc(ticketId)))]);
    if (!eventDoc.exists) throw new ApiError(500, 'Nie można zwolnić biletów rezerwacji.', 'EVENT_MISSING');
    if (emailJobDoc.exists && emailJobDoc.get('status') === 'PROCESSING') throw new ApiError(409, 'Potwierdzenie jest właśnie wysyłane. Spróbuj anulować za chwilę.', 'EMAIL_IN_PROGRESS');
    const event = eventDoc.data()!;
    const now = new Date().toISOString();
    const emailStatus = emailJobDoc.exists && ['QUEUED', 'FAILED'].includes(String(emailJobDoc.get('status'))) ? 'NOT_REQUESTED' : current.emailStatus;
    const cancelled: ReservationRecord = { ...current, status: 'CANCELLED', emailStatus, updatedAt: now };
    tx.update(eventRef, { ...releasedInventory(event, current.quantity), updatedAt: now });
    writeSeatRelease(tx, release, { status: cancelled.status, updatedAt: cancelled.updatedAt });
    if (cancelled.emailStatus !== current.emailStatus) tx.update(ref, { emailStatus: cancelled.emailStatus });
    if (emailJobDoc.exists && ['QUEUED', 'FAILED'].includes(String(emailJobDoc.get('status')))) tx.update(emailJobRef, { status: 'CANCELLED', updatedAt: now });
    for (const ticketDoc of ticketDocs) if (ticketDoc.exists) tx.update(ticketDoc.ref, { status: 'CANCELLED' });
    return cancelled;
  });
}

export async function getTickets(id: string, userId: string): Promise<Array<TicketRecord & { status?: string }>> {
  const reservation = await db.collection('reservations').doc(id).get();
  if (!reservation.exists) throw new ApiError(404, 'Nie znaleziono rezerwacji.', 'NOT_FOUND');
  if (reservation.get('userId') !== userId) throw new ApiError(403, 'To nie jest Twoja rezerwacja.', 'FORBIDDEN');
  if (reservation.get('status') !== 'CONFIRMED') throw new ApiError(409, 'Bilety będą dostępne po potwierdzeniu zakupu.', 'TICKETS_NOT_READY');
  const tickets = await db.collection('tickets').where('reservationId', '==', id).get();
  return tickets.docs.map(doc => ({ id: doc.id, ...doc.data() } as TicketRecord & { status?: string }));
}

export async function retryEmail(id: string, userId: string): Promise<ReservationRecord> {
  const ref = db.collection('reservations').doc(id);
  const queued = await trackedTransaction('retryEmail', async tx => {
    const jobRef = db.collection('emailJobs').doc(id);
    const [snapshot, job] = await Promise.all([tx.get(ref), tx.get(jobRef)]);
    if (!snapshot.exists) throw new ApiError(404, 'Nie znaleziono rezerwacji.', 'NOT_FOUND');
    const reservation = asReservation(snapshot.id, snapshot.data()!);
    if (reservation.userId !== userId) throw new ApiError(403, 'To nie jest Twoja rezerwacja.', 'FORBIDDEN');
    if (reservation.status !== 'CONFIRMED') throw new ApiError(409, 'Potwierdzenie jest dostępne dopiero po zakupie.', 'CHECKOUT_NOT_COMPLETE');
    if (job.exists && job.get('status') === 'PROCESSING') throw new ApiError(409, 'Potwierdzenie jest właśnie wysyłane. Spróbuj za chwilę.', 'EMAIL_IN_PROGRESS');
    const retryVersion = Number(job.get('retryVersion') ?? 0) + 1;
    const now = new Date().toISOString();
    if (job.exists) tx.update(jobRef, { status: 'QUEUED', nextAttemptAt: now, leaseUntil: null, retryVersion, updatedAt: now });
    else tx.create(jobRef, { reservationId: id, status: 'QUEUED', attempts: 0, nextAttemptAt: now, retryVersion, createdAt: now, updatedAt: now });
    tx.update(ref, { emailStatus: 'QUEUED', updatedAt: now });
    return { reservation: { ...reservation, emailStatus: 'QUEUED' as const, updatedAt: now }, retryVersion };
  });
  if (config.tasksEnabled) {
    try { await enqueueEmailJob(id, queued.retryVersion); }
    catch (error) { console.error(JSON.stringify({ level: 'error', message: 'Cloud Tasks retry dispatch failed; outbox remains retryable', reservationId: id, error: error instanceof Error ? error.message : 'unknown' })); }
    return queued.reservation;
  }
  const emailStatus = await processEmailJob(id);
  const latest = await ref.get();
  return { ...queued.reservation, ...(latest.data() ?? {}), id, emailStatus: emailStatus === 'PROCESSING' || emailStatus === 'CANCELLED' ? 'QUEUED' : emailStatus } as ReservationRecord;
}

const STATUSES: ReservationStatus[] = ['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'PAYMENT_FAILED', 'EXPIRED'];
/** Sales overview for the organizer: counts/tickets/revenue per status via aggregation queries, plus the seat occupancy. */
export async function getEventStats(eventId: string, actor: { uid: string; isAdmin: boolean }): Promise<EventStats> {
  const eventDoc = await db.collection('events').doc(eventId).get();
  if (!eventDoc.exists) throw new ApiError(404, 'Nie znaleziono wydarzenia.', 'NOT_FOUND');
  if (!actor.isAdmin && eventDoc.get('managerId') !== actor.uid) throw new ApiError(403, 'Możesz przeglądać statystyki tylko swoich wydarzeń.', 'FORBIDDEN');
  const now = new Date().toISOString();
  // Count and sums run as separate aggregations: a combined one may skip documents that lack a summed
  // field (reservations created before prices existed have no `totalPrice`).
  const aggregates = await Promise.all(STATUSES.map(async status => {
    const query = db.collection('reservations').where('eventId', '==', eventId).where('status', '==', status);
    const [count, tickets, revenue] = await Promise.all([query.count().get(), query.aggregate({ value: AggregateField.sum('quantity') }).get(), query.aggregate({ value: AggregateField.sum('totalPrice') }).get()]);
    return { reservations: count.data().count, tickets: Number(tickets.data().value ?? 0), revenue: Number(revenue.data().value ?? 0) };
  }));
  const byStatus = Object.fromEntries(STATUSES.map((status, index) => [status, aggregates[index]!])) as EventStats['byStatus'];
  const seatMap = eventDoc.get('seatMap') as SeatMap | undefined;
  let seats: EventStats['seats'];
  if (seatMap) {
    const locks = await eventDoc.ref.collection('seats').select('status', 'expiresAt').get();
    seats = { seatMap, sold: [], held: [] };
    for (const lock of locks.docs) {
      if (lock.get('status') === 'SOLD') seats.sold.push(lock.id);
      else if (seatIsActive(lock.data(), now)) seats.held.push(lock.id);
    }
  }
  return { eventId, capacity: Number(eventDoc.get('capacity')), available: Number(eventDoc.get('available')), reserved: Number(eventDoc.get('reserved')), byStatus, ...(seats ? { seats } : {}), checkedAt: now };
}

