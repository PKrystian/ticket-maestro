import { z } from 'zod';

export const roleSchema = z.enum(['USER', 'MANAGER', 'ADMIN']);
export type Role = z.infer<typeof roleSchema>;
export const eventStatusSchema = z.enum(['DRAFT', 'PUBLISHED', 'CANCELLED', 'COMPLETED']);
export type EventStatus = z.infer<typeof eventStatusSchema>;
export const reservationStatusSchema = z.enum(['PENDING_PAYMENT', 'CONFIRMED', 'CANCELLED', 'PAYMENT_FAILED', 'EXPIRED']);
export type ReservationStatus = z.infer<typeof reservationStatusSchema>;
export const emailStatusSchema = z.enum(['NOT_REQUESTED', 'QUEUED', 'SIMULATED', 'SENT', 'FAILED']);
export type EmailStatus = z.infer<typeof emailStatusSchema>;
const safeImageUrl = z.string().url().refine(value => {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); }
  catch { return false; }
}, 'Adres grafiki musi używać HTTP lub HTTPS.').or(z.literal(''));

/** How long an unpaid reservation keeps its tickets/seats before they return to the pool. */
export const RESERVATION_HOLD_MS = 10 * 60 * 1000;
export const MAX_TICKETS_PER_RESERVATION = 5;
export const MAX_SEATED_CAPACITY = 5000;

/** Polish plural: forms = [1, 2–4 (not 12–14), 5+] e.g. ['bilet', 'bilety', 'biletów']. */
export function pluralPl(count: number, forms: readonly [string, string, string]): string {
  const abs = Math.abs(count); const last = abs % 10; const lastTwo = abs % 100;
  if (abs === 1) return forms[0];
  return last >= 2 && last <= 4 && (lastTwo < 12 || lastTwo > 14) ? forms[1] : forms[2];
}
export const ticketCountLabel = (count: number) => `${count} ${pluralPl(count, ['bilet', 'bilety', 'biletów'])}`;
export const seatCountLabel = (count: number) => `${count} ${pluralPl(count, ['miejsce', 'miejsca', 'miejsc'])}`;
/** Message used when the pool cannot cover a request. */
export function remainingTicketsMessage(available: number): string {
  if (available <= 0) return 'Bilety zostały wyprzedane.';
  return `${pluralPl(available, ['Pozostał', 'Pozostały', 'Pozostało'])} tylko ${ticketCountLabel(available)}.`;
}

/** Prices are integers in grosze (1 zł = 100) to avoid floating point errors. */
export const priceSchema = z.number().int().min(0).max(1_000_000);
const plnFormat = new Intl.NumberFormat('pl-PL', { style: 'currency', currency: 'PLN', minimumFractionDigits: 0, maximumFractionDigits: 2 });
export function formatPrice(grosze: number): string { return grosze === 0 ? 'Bezpłatne' : plnFormat.format(grosze / 100); }

export const sectionIdSchema = z.string().regex(/^[A-Z][A-Z0-9]{0,5}$/, 'Identyfikator sektora: wielkie litery i cyfry, maks. 6 znaków.');
export const seatSectionSchema = z.object({
  id: sectionIdSchema,
  name: z.string().trim().min(1).max(40),
  rows: z.number().int().min(1).max(60),
  seatsPerRow: z.number().int().min(1).max(60),
  /** Sections with the same tier are drawn side by side; lower tiers are closer to the stage. */
  tier: z.number().int().min(0).max(5).default(0),
  /** Seat numbers after which an aisle gap is drawn. */
  aisles: z.array(z.number().int().min(1).max(59)).max(10).optional(),
  /** Price of one seat in this section, in grosze; falls back to the event price. */
  price: priceSchema.optional()
});
export type SeatSection = z.infer<typeof seatSectionSchema>;
export const seatMapSchema = z.object({
  stageLabel: z.string().trim().min(1).max(40).optional(),
  sections: z.array(seatSectionSchema).min(1).max(12)
}).superRefine((map, ctx) => {
  const ids = map.sections.map(section => section.id);
  if (new Set(ids).size !== ids.length) ctx.addIssue({ code: 'custom', message: 'Identyfikatory sektorów muszą być unikalne.', path: ['sections'] });
  if (seatMapCapacity(map) > MAX_SEATED_CAPACITY) ctx.addIssue({ code: 'custom', message: `Plan sali może mieć maksymalnie ${MAX_SEATED_CAPACITY} miejsc.`, path: ['sections'] });
});
export type SeatMap = z.infer<typeof seatMapSchema>;

export function seatMapCapacity(map: { sections: ReadonlyArray<{ rows: number; seatsPerRow: number }> }): number {
  return map.sections.reduce((sum, section) => sum + section.rows * section.seatsPerRow, 0);
}
export function seatId(sectionId: string, row: number, seat: number): string { return `${sectionId}-${row}-${seat}`; }
export function parseSeatId(id: string): { sectionId: string; row: number; seat: number } | null {
  const match = /^([A-Z][A-Z0-9]{0,5})-(\d{1,2})-(\d{1,2})$/.exec(id);
  if (!match) return null;
  return { sectionId: match[1]!, row: Number(match[2]), seat: Number(match[3]) };
}
export function findSeat(map: SeatMap, id: string): { section: SeatSection; row: number; seat: number } | null {
  const parsed = parseSeatId(id);
  if (!parsed) return null;
  const section = map.sections.find(item => item.id === parsed.sectionId);
  if (!section || parsed.row < 1 || parsed.row > section.rows || parsed.seat < 1 || parsed.seat > section.seatsPerRow) return null;
  return { section, row: parsed.row, seat: parsed.seat };
}
/** Price of one seat in grosze: section price, else the event price, else free. */
export function seatPrice(map: SeatMap | undefined, id: string, eventPrice = 0): number {
  const found = map ? findSeat(map, id) : null;
  return found?.section.price ?? eventPrice;
}
/** Lowest price a buyer can pay for one ticket of the event. */
export function minPrice(event: { price?: number | undefined; seatMap?: SeatMap | undefined }): number {
  if (!event.seatMap) return event.price ?? 0;
  return Math.min(...event.seatMap.sections.map(section => section.price ?? event.price ?? 0));
}
export function seatLabel(map: SeatMap | undefined, id: string): string {
  const found = map ? findSeat(map, id) : null;
  if (found) return `${found.section.name}, rząd ${found.row}, miejsce ${found.seat}`;
  const parsed = parseSeatId(id);
  return parsed ? `Sektor ${parsed.sectionId}, rząd ${parsed.row}, miejsce ${parsed.seat}` : id;
}
/** Stable order: section order in the map, then row, then seat number. */
export function sortSeatIds(map: SeatMap, ids: readonly string[]): string[] {
  const order = new Map(map.sections.map((section, index) => [section.id, index]));
  return [...ids].sort((a, b) => {
    const left = parseSeatId(a)!; const right = parseSeatId(b)!;
    return (order.get(left.sectionId) ?? 0) - (order.get(right.sectionId) ?? 0) || left.row - right.row || left.seat - right.seat;
  });
}

export const eventInputSchema = z.object({
  title: z.string().trim().min(3).max(120),
  description: z.string().trim().min(10).max(5000),
  category: z.string().trim().min(2).max(60),
  date: z.string().datetime(),
  location: z.string().trim().min(3).max(180),
  imageUrl: safeImageUrl,
  capacity: z.number().int().min(10).max(20000),
  status: eventStatusSchema.default('PUBLISHED'),
  /** Ticket price in grosze (general admission, and default for seat sections without a price). */
  price: priceSchema.optional(),
  /** Present for numbered seating; absent for general admission (ticket pool only). */
  seatMap: seatMapSchema.optional()
}).superRefine((event, ctx) => {
  if (event.seatMap && seatMapCapacity(event.seatMap) !== event.capacity) ctx.addIssue({ code: 'custom', message: 'Pojemność musi być równa liczbie miejsc na planie sali.', path: ['capacity'] });
});
export type EventInput = z.infer<typeof eventInputSchema>;

export const seatIdSchema = z.string().refine(value => parseSeatId(value) !== null, 'Nieprawidłowy identyfikator miejsca.');
export const reservationInputSchema = z.union([
  z.strictObject({ quantity: z.number().int().min(1).max(MAX_TICKETS_PER_RESERVATION) }),
  z.strictObject({
    seats: z.array(seatIdSchema).min(1).max(MAX_TICKETS_PER_RESERVATION)
      .refine(seats => new Set(seats).size === seats.length, 'Każde miejsce można wybrać tylko raz.')
  })
]);
export type ReservationInput = z.infer<typeof reservationInputSchema>;

export interface SeatAvailability {
  eventId: string;
  seatMap: SeatMap;
  /** Seats that are sold or held by an unexpired reservation. */
  taken: string[];
  available: number;
  capacity: number;
  checkedAt: string;
}

export interface EventRecord extends EventInput {
  id: string;
  available: number;
  reserved: number;
  titleNormalized: string;
  managerId: string;
  createdAt: string;
  updatedAt: string;
}

export interface TicketRecord {
  id: string;
  reservationId: string;
  eventId: string;
  ownerId: string;
  code: string;
  createdAt: string;
  status?: string;
  seat?: string;
  seatLabel?: string;
  price?: number;
}

export interface ReservationRecord {
  id: string;
  eventId: string;
  eventTitle: string;
  userId: string;
  email: string;
  quantity: number;
  status: ReservationStatus;
  ticketIds: string[];
  emailStatus: EmailStatus;
  idempotencyKey: string;
  /** Numbered seats held by this reservation (seated events only). */
  seats?: string[];
  seatLabels?: string[];
  /** Price per ticket/seat (same order as `seats`) and total, in grosze; payment itself is only simulated. */
  unitPrices?: number[];
  totalPrice?: number;
  /** Unpaid reservations are released after this moment. */
  expiresAt?: string;
  createdAt: string;
  updatedAt: string;
  eventDate: string;
}

export interface Page<T> { items: T[]; page: number; pageSize: number; total: number; hasMore: boolean; nextCursor?: string }
export interface AuthUser { uid: string; email: string; role: Role }

export interface EventStats {
  eventId: string;
  capacity: number;
  available: number;
  reserved: number;
  byStatus: Record<ReservationStatus, { reservations: number; tickets: number; revenue: number }>;
  seats?: { seatMap: SeatMap; sold: string[]; held: string[] };
  checkedAt: string;
}

