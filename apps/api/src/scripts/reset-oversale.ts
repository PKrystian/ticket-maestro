import { db } from '../firebase.js';
import { loadFixtures, type LoadFixtureId } from './fixtures.js';

if (!process.env.FIRESTORE_EMULATOR_HOST) throw new Error('The oversale fixture can only be reset against the local Firestore emulator.');
// Usage: reset-oversale.ts [load-oversale-event|load-seat-event]
const eventId = (process.argv.slice(2).find(argument => !argument.startsWith('-')) ?? 'load-oversale-event') as LoadFixtureId;
const fixture = loadFixtures[eventId];
if (!fixture) throw new Error(`Unknown load fixture. Use one of: ${Object.keys(loadFixtures).join(', ')}.`);
const reservationSnapshot = await db.collection('reservations').where('eventId', '==', eventId).get();
const reservationIds = reservationSnapshot.docs.map(doc => doc.id);
const batches: Array<Promise<unknown>> = [];
let batch = db.batch(); let writes = 0;
async function commitIfFull() { if (writes >= 400) { batches.push(batch.commit()); batch = db.batch(); writes = 0; } }
for (const reservation of reservationSnapshot.docs) {
  const tickets = await db.collection('tickets').where('reservationId', '==', reservation.id).get();
  for (const ticket of tickets.docs) { batch.delete(ticket.ref); writes++; await commitIfFull(); }
  batch.delete(reservation.ref); writes++; await commitIfFull();
}
const idempotency = await db.collection('idempotencyKeys').where('eventId', '==', eventId).get();
for (const key of idempotency.docs) { batch.delete(key.ref); writes++; await commitIfFull(); }
// Seat locks: the current single seat-state document, plus per-seat documents left by older versions.
const seatLocks = await db.collection('events').doc(eventId).collection('seats').get();
for (const lock of seatLocks.docs) { batch.delete(lock.ref); writes++; await commitIfFull(); }
batch.delete(db.collection('events').doc(eventId).collection('seatState').doc('current')); writes++; await commitIfFull();
await Promise.all(batches);
const now = new Date().toISOString();
const event = db.collection('events').doc(eventId);
await event.set({ id: eventId, title: fixture.title, titleNormalized: fixture.title.toLocaleLowerCase('pl-PL'), description: fixture.description, category: 'Technologia', date: new Date(Date.now() + fixture.days * 86_400_000).toISOString(), location: 'Emulator TicketMaestro', imageUrl: '', capacity: fixture.capacity, available: fixture.capacity, reserved: 0, price: fixture.price, ...(fixture.seatMap ? { seatMap: fixture.seatMap } : {}), status: 'PUBLISHED', managerId: 'load-fixture', createdAt: now, updatedAt: now, seedKey: 'ticket-maestro-load-fixture-v1' });
if (writes) await batch.commit();
console.log(`Load fixture reset. Removed ${reservationIds.length} prior reservations and all seat locks; event ${eventId} has ${fixture.capacity} available tickets.`);
