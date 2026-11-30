import { describe, expect, it } from 'vitest';
import { eventInputSchema, findSeat, formatPrice, minPrice, pluralPl, remainingTicketsMessage, seatPrice, ticketCountLabel, parseSeatId, reservationInputSchema, roleSchema, seatLabel, seatMapCapacity, seatMapSchema, sortSeatIds, type SeatMap } from './index.js';

describe('shared validation contracts', () => {
  it('accepts supported roles and rejects client-created elevated roles as invalid input for public flows', () => {
    expect(roleSchema.safeParse('USER').success).toBe(true);
    expect(roleSchema.safeParse('SUPERUSER').success).toBe(false);
  });
  it('limits reservation quantities to one through five tickets', () => {
    for (const quantity of [1, 2, 3, 4, 5]) expect(reservationInputSchema.safeParse({ quantity }).success).toBe(true);
    for (const quantity of [0, 6, -1, 1.5]) expect(reservationInputSchema.safeParse({ quantity }).success).toBe(false);
  });
  it('validates event capacity, date, and safe image URL fields', () => {
    const valid = { title: 'Koncert testowy', description: 'Wydarzenie do sprawdzenia walidacji danych.', category: 'Muzyka', date: new Date(Date.now() + 86_400_000).toISOString(), location: 'Poznań', imageUrl: '', capacity: 10, status: 'PUBLISHED' };
    expect(eventInputSchema.safeParse(valid).success).toBe(true);
    expect(eventInputSchema.safeParse({ ...valid, capacity: 9 }).success).toBe(false);
    expect(eventInputSchema.safeParse({ ...valid, imageUrl: 'javascript:alert(1)' }).success).toBe(false);
  });
  it('accepts either a ticket quantity or one to five distinct seats, never both', () => {
    expect(reservationInputSchema.safeParse({ seats: ['A-1-1'] }).success).toBe(true);
    expect(reservationInputSchema.safeParse({ seats: ['A-1-1', 'A-1-2', 'B-3-4', 'P-10-12', 'BL-2-2'] }).success).toBe(true);
    expect(reservationInputSchema.safeParse({ seats: [] }).success).toBe(false);
    expect(reservationInputSchema.safeParse({ seats: ['A-1-1', 'A-1-2', 'A-1-3', 'A-1-4', 'A-1-5', 'A-1-6'] }).success).toBe(false);
    expect(reservationInputSchema.safeParse({ seats: ['A-1-1', 'A-1-1'] }).success).toBe(false);
    expect(reservationInputSchema.safeParse({ seats: ['a-1-1'] }).success).toBe(false);
    expect(reservationInputSchema.safeParse({ seats: ['A-1-1'], quantity: 1 }).success).toBe(false);
  });
  it('validates seat maps and ties event capacity to the number of seats', () => {
    const seatMap: SeatMap = { stageLabel: 'SCENA', sections: [{ id: 'P', name: 'Parter', rows: 10, seatsPerRow: 20, tier: 0 }, { id: 'B', name: 'Balkon', rows: 2, seatsPerRow: 10, tier: 1 }] };
    expect(seatMapCapacity(seatMap)).toBe(220);
    const event = { title: 'Koncert w sali', description: 'Wydarzenie z miejscami numerowanymi.', category: 'Muzyka', date: new Date(Date.now() + 86_400_000).toISOString(), location: 'Poznań', imageUrl: '', status: 'PUBLISHED' };
    expect(eventInputSchema.safeParse({ ...event, capacity: 220, seatMap }).success).toBe(true);
    expect(eventInputSchema.safeParse({ ...event, capacity: 200, seatMap }).success).toBe(false);
    expect(seatMapSchema.safeParse({ sections: [seatMap.sections[0], seatMap.sections[0]] }).success).toBe(false);
    expect(seatMapSchema.safeParse({ sections: [{ id: 'A', name: 'Ogromny', rows: 60, seatsPerRow: 60 }, { id: 'B', name: 'Drugi', rows: 60, seatsPerRow: 60 }] }).success).toBe(false);
  });
  it('parses, labels and orders seat identifiers against the hall plan', () => {
    const seatMap: SeatMap = { sections: [{ id: 'P', name: 'Parter', rows: 3, seatsPerRow: 5, tier: 0 }, { id: 'B', name: 'Balkon', rows: 1, seatsPerRow: 5, tier: 1 }] };
    expect(parseSeatId('P-2-10')).toEqual({ sectionId: 'P', row: 2, seat: 10 });
    expect(parseSeatId('P-2')).toBeNull();
    expect(findSeat(seatMap, 'P-3-5')).not.toBeNull();
    expect(findSeat(seatMap, 'P-4-1')).toBeNull();
    expect(findSeat(seatMap, 'X-1-1')).toBeNull();
    expect(seatLabel(seatMap, 'B-1-2')).toBe('Balkon, rząd 1, miejsce 2');
    expect(sortSeatIds(seatMap, ['B-1-1', 'P-2-3', 'P-1-5', 'P-2-1'])).toEqual(['P-1-5', 'P-2-1', 'P-2-3', 'B-1-1']);
  });
  it('uses correct Polish plural forms in counts and inventory messages', () => {
    expect([1, 2, 4, 5, 12, 14, 22, 25, 101].map(ticketCountLabel)).toEqual(['1 bilet', '2 bilety', '4 bilety', '5 biletów', '12 biletów', '14 biletów', '22 bilety', '25 biletów', '101 biletów']);
    expect(pluralPl(3, ['osoba', 'osoby', 'osób'])).toBe('osoby');
    expect(remainingTicketsMessage(1)).toBe('Pozostał tylko 1 bilet.');
    expect(remainingTicketsMessage(4)).toBe('Pozostały tylko 4 bilety.');
    expect(remainingTicketsMessage(5)).toBe('Pozostało tylko 5 biletów.');
    expect(remainingTicketsMessage(0)).toBe('Bilety zostały wyprzedane.');
  });
  it('prices seats by section with the event price as fallback', () => {
    const seatMap: SeatMap = { sections: [{ id: 'P', name: 'Parter', rows: 2, seatsPerRow: 5, tier: 0, price: 12000 }, { id: 'B', name: 'Balkon', rows: 1, seatsPerRow: 5, tier: 1 }] };
    expect(seatPrice(seatMap, 'P-1-1', 5000)).toBe(12000);
    expect(seatPrice(seatMap, 'B-1-1', 5000)).toBe(5000);
    expect(minPrice({ price: 5000, seatMap })).toBe(5000);
    expect(minPrice({ price: 8900 })).toBe(8900);
    expect(formatPrice(0)).toBe('Bezpłatne');
    expect(formatPrice(4999).replace(/\s/g, ' ')).toBe('49,99 zł');
  });
});

