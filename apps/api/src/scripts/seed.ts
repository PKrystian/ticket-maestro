import { auth, db } from '../firebase.js';
import { loadSeatMap } from './fixtures.js';
import { seatMapCapacity, type EventInput, type SeatMap } from '@ticket-maestro/shared';

if (!process.env.FIRESTORE_EMULATOR_HOST || !process.env.FIREBASE_AUTH_EMULATOR_HOST) {
  throw new Error('Seed is restricted to local Firebase emulators. Set both emulator host variables.');
}

const now = Date.now();
const future = (days: number) => new Date(now + days * 86_400_000).toISOString();
const zl = (value: number) => value * 100;
const section = (id: string, name: string, rows: number, seatsPerRow: number, tier = 0, aisles?: number[], price?: number) => ({ id, name, rows, seatsPerRow, tier, ...(aisles ? { aisles } : {}), ...(price !== undefined ? { price: zl(price) } : {}) });
const seatMaps: Record<string, SeatMap> = {
  'load-seat-event': loadSeatMap,
  'jazz-nad-warta': { stageLabel: 'SCENA', sections: [section('P', 'Parter', 12, 15, 0, [5, 10], 120), section('B', 'Balkon', 4, 15, 1, [5, 10], 80)] },
  'design-meetup': { stageLabel: 'EKRAN', sections: [section('S', 'Sala główna', 8, 10, 0, [5])] },
  'kino-pod-gwiazdami': { stageLabel: 'EKRAN', sections: [section('L', 'Strefa A', 10, 25, 0, [12], 35), section('R', 'Strefa B', 10, 25, 1, [12], 25)] },
  'startup-summit': { stageLabel: 'SCENA GŁÓWNA', sections: [section('BL', 'Balkon lewy', 10, 15, 0, undefined, 199), section('P', 'Parter', 30, 30, 0, [10, 20], 299), section('BR', 'Balkon prawy', 10, 15, 0, undefined, 199)] }
};
const withSeats = (id: string, input: Omit<EventInput, 'seatMap'>): EventInput => seatMaps[id] ? { ...input, capacity: seatMapCapacity(seatMaps[id]), seatMap: seatMaps[id] } : input;

const baseEvents: Array<{ id: string; input: Omit<EventInput, 'seatMap'> }> = [
  { id: 'koncert-na-stadionie', input: { title: 'Noc Świateł — koncert na Stadionie', description: 'Największe polskie głosy, spektakularna scena i wieczór pełen muzyki. Bramy otwierają się dwie godziny przed koncertem.', category: 'Muzyka', date: future(30), location: 'Enea Stadion, Poznań', imageUrl: '', capacity: 10, price: zl(189), status: 'PUBLISHED' } },
  { id: 'load-oversale-event', input: { title: 'Eksperyment obciążeniowy — 10 biletów', description: 'Deterministyczne wydarzenie do lokalnego eksperymentu współbieżności rezerwacji.', category: 'Technologia', date: future(90), location: 'Emulator TicketMaestro', imageUrl: '', capacity: 10, price: zl(50), status: 'PUBLISHED' } },
  { id: 'load-seat-event', input: { title: 'Eksperyment obciążeniowy — miejsca numerowane', description: 'Deterministyczne wydarzenie z planem sali do lokalnego testu współbieżnego wyboru miejsc.', category: 'Technologia', date: future(95), location: 'Emulator TicketMaestro', imageUrl: '', capacity: 200, price: zl(60), status: 'PUBLISHED' } },
  { id: 'jazz-nad-warta', input: { title: 'Jazz nad Wartą', description: 'Kameralny koncert jazzowy w industrialnej przestrzeni nad rzeką. W programie standardy i autorskie kompozycje.', category: 'Muzyka', date: future(18), location: 'KontenerART, Poznań', imageUrl: '', capacity: 240, price: zl(80), status: 'PUBLISHED' } },
  { id: 'design-meetup', input: { title: 'Design Systems Meetup', description: 'Praktyczne spotkanie o projektowaniu, dostępności i skalowaniu systemów designu. Wstęp obejmuje warsztat i przerwę kawową.', category: 'Technologia', date: future(12), location: 'Concordia Design, Poznań', imageUrl: '', capacity: 80, price: zl(49), status: 'PUBLISHED' } },
  { id: 'kino-pod-gwiazdami', input: { title: 'Kino pod gwiazdami', description: 'Letni seans plenerowy z leżakami i strefą gastronomiczną. Tytuł filmu ogłaszamy tydzień przed wydarzeniem.', category: 'Kultura', date: future(45), location: 'Park Cytadela, Poznań', imageUrl: '', capacity: 500, price: zl(25), status: 'PUBLISHED' } },
  { id: 'bieg-miejski', input: { title: 'Poznański Bieg Miejski 10K', description: 'Dziesięć kilometrów przez centrum miasta. Pakiet startowy, pomiar czasu i medal na mecie.', category: 'Sport', date: future(60), location: 'Plac Wolności, Poznań', imageUrl: '', capacity: 3000, price: zl(89), status: 'PUBLISHED' } },
  { id: 'startup-summit', input: { title: 'Startup Summit Wielkopolska', description: 'Dzień rozmów o przedsiębiorczości, inwestycjach i budowaniu produktów. Scena główna, sesje mentoringowe i networking.', category: 'Biznes', date: future(25), location: 'Międzynarodowe Targi Poznańskie', imageUrl: '', capacity: 1200, price: zl(199), status: 'PUBLISHED' } },
  { id: 'warsztaty-fotograficzne', input: { title: 'Warsztaty fotografii ulicznej', description: 'Spacer fotograficzny z praktycznymi ćwiczeniami kompozycji i światła. Zabierz własny aparat lub telefon.', category: 'Warsztaty', date: future(8), location: 'Stary Rynek, Poznań', imageUrl: '', capacity: 16, price: zl(150), status: 'PUBLISHED' } },
  { id: 'festiwal-miejski', input: { title: 'Festiwal Miejski 2027', description: 'Weekend koncertów, lokalnego jedzenia, sztuki i aktywności dla całej rodziny.', category: 'Festiwal', date: future(150), location: 'Park Jana Pawła II, Poznań', imageUrl: '', capacity: 20000, price: zl(249), status: 'PUBLISHED' } }
];
const demoEvents: Array<{ id: string; input: EventInput }> = baseEvents.map(({ id, input }) => ({ id, input: withSeats(id, input) }));

async function ensureDemoUser(email: string, password: string, role: 'USER' | 'MANAGER' | 'ADMIN') {
  let user;
  try { user = await auth.getUserByEmail(email); }
  catch { user = await auth.createUser({ email, password, displayName: role === 'ADMIN' ? 'Administrator' : role === 'MANAGER' ? 'Organizator' : 'Użytkownik demo' }); }
  await db.collection('users').doc(user.uid).set({ uid: user.uid, email, role, createdAt: new Date().toISOString() }, { merge: true });
}

await Promise.all([
  ensureDemoUser('admin@ticketmaestro.local', 'TicketMaestro123!', 'ADMIN'),
  ensureDemoUser('manager@ticketmaestro.local', 'TicketMaestro123!', 'MANAGER'),
  ensureDemoUser('user@ticketmaestro.local', 'TicketMaestro123!', 'USER')
]);

const loadUserCountArg = process.argv.find(argument => argument.startsWith('--load-users='));
const loadUserCount = loadUserCountArg ? Number(loadUserCountArg.split('=')[1]) : 0;
if (loadUserCount > 0) {
  if (!Number.isInteger(loadUserCount) || loadUserCount > 500) throw new Error('Load user count must be an integer from 1 to 500.');
  for (let offset = 1; offset <= loadUserCount; offset += 25) {
    await Promise.all(Array.from({ length: Math.min(25, loadUserCount - offset + 1) }, (_, index) => {
      const id = String(offset + index).padStart(4, '0');
      return ensureDemoUser(`load-${id}@ticketmaestro.local`, 'TicketMaestro123!', 'USER');
    }));
  }
}

const manager = await auth.getUserByEmail('manager@ticketmaestro.local');
for (const { id, input } of demoEvents) {
  const ref = db.collection('events').doc(id);
  const current = await ref.get();
  if (!current.exists) {
    await ref.create({ ...input, id, titleNormalized: input.title.toLocaleLowerCase('pl-PL'), available: input.capacity, reserved: 0, managerId: manager.uid, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), seedKey: 'ticket-maestro-demo-v1' });
  } else if (input.seatMap && !current.get('seatMap') && Number(current.get('reserved') ?? 0) === 0) {
    // Upgrade an untouched event from an older seed to numbered seating.
    await ref.update({ seatMap: input.seatMap, capacity: input.capacity, available: input.capacity, ...(input.price !== undefined ? { price: input.price } : {}), updatedAt: new Date().toISOString() });
  } else if (current.get('price') === undefined && input.price !== undefined) {
    // Older seeds had no prices: add them (section prices only when the plan layout is unchanged).
    const currentMap = current.get('seatMap') as SeatMap | undefined;
    const sameLayout = currentMap && input.seatMap && currentMap.sections.length === input.seatMap.sections.length && currentMap.sections.every((item, index) => item.id === input.seatMap!.sections[index]!.id && item.rows === input.seatMap!.sections[index]!.rows && item.seatsPerRow === input.seatMap!.sections[index]!.seatsPerRow);
    await ref.update({ price: input.price, ...(sameLayout ? { seatMap: { ...currentMap, sections: currentMap.sections.map((item, index) => ({ ...item, ...(input.seatMap!.sections[index]!.price !== undefined ? { price: input.seatMap!.sections[index]!.price } : {}) })) } } : {}), updatedAt: new Date().toISOString() });
  }
}

// Older versions stored one document per locked seat (events/{id}/seats/{seatId}). Move such locks into
// the single seat-state document so existing local reservations keep their seats. Idempotent.
for (const { id, input } of demoEvents) {
  if (!input.seatMap) continue;
  const legacy = await db.collection('events').doc(id).collection('seats').get();
  if (legacy.empty) continue;
  const state = db.collection('events').doc(id).collection('seatState').doc('current');
  const current = (await state.get()).get('seats') ?? {};
  const migrated = Object.fromEntries(legacy.docs.filter(doc => !current[doc.id]).map(doc => [doc.id, { r: String(doc.get('reservationId')), s: doc.get('status') === 'SOLD' ? 'SOLD' : 'HELD', ...(doc.get('status') === 'SOLD' ? {} : { e: String(doc.get('expiresAt') ?? '') }) }]));
  const batch = db.batch();
  batch.set(state, { seats: migrated, updatedAt: new Date().toISOString() }, { merge: true });
  for (const doc of legacy.docs) batch.delete(doc.ref);
  await batch.commit();
}

if (process.argv.includes('--large')) {
  const count = 10_000 - demoEvents.length;
  for (let offset = 0; offset < count; offset += 400) {
    const rows = Array.from({ length: Math.min(400, count - offset) }, (_, index) => {
      const eventNumber = offset + index + 1;
      const capacity = [10, 80, 500, 3000, 20000][(eventNumber - 1) % 5]!;
      const id = `generated-${String(eventNumber).padStart(5, '0')}`;
      // Mid-sized generated events get numbered seating; the rest stay general admission.
      const seatMap: SeatMap | undefined = capacity === 80 ? { stageLabel: 'SCENA', sections: [section('A', 'Sala', 8, 10, 0, [5])] }
        : capacity === 500 ? { stageLabel: 'SCENA', sections: [section('P', 'Parter', 15, 20, 0, [10]), section('B', 'Balkon', 10, 20, 1, [10])] } : undefined;
      return {
        ref: db.collection('events').doc(id),
        data: { id, title: `Demonstracja skalowania ${eventNumber}`, titleNormalized: `demonstracja skalowania ${eventNumber}`, description: 'Deterministyczne wydarzenie testowe do eksperymentów z paginacją.', category: ['Muzyka', 'Technologia', 'Kultura', 'Sport'][(eventNumber - 1) % 4]!, date: future((eventNumber - 1) % 300 + 1), location: 'Poznań', imageUrl: '', capacity, available: capacity, reserved: 0, price: zl([30, 45, 60, 90, 120][(eventNumber - 1) % 5]!), ...(seatMap ? { seatMap } : {}), status: 'PUBLISHED', managerId: manager.uid, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(), seedKey: 'ticket-maestro-generated-v1' }
      };
    });
    const existing = await db.getAll(...rows.map(row => row.ref));
    const batch = db.batch();
    let writes = 0;
    existing.forEach((snapshot, index) => {
      const row = rows[index]!.data;
      if (!snapshot.exists) { batch.create(snapshot.ref, row); writes++; }
      else if (row.seatMap && !snapshot.get('seatMap') && Number(snapshot.get('reserved') ?? 0) === 0) { batch.update(snapshot.ref, { seatMap: row.seatMap, updatedAt: row.updatedAt }); writes++; }
    });
    if (writes) await batch.commit();
  }
}
console.log(`Seed complete: ${3 + loadUserCount} demo users, ${demoEvents.length} base events (${demoEvents.filter(event => event.input.seatMap).length} with numbered seating)${process.argv.includes('--large') ? ' plus generated scale dataset' : ''}.`);
