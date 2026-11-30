import { describe, expect, it } from 'vitest';
import type { SeatMap } from '@ticket-maestro/shared';
import { bestAvailable, priceTiers, seatsTotal } from './seat-map';

const map: SeatMap = { sections: [
  { id: 'P', name: 'Parter', rows: 3, seatsPerRow: 10, tier: 0, aisles: [5], price: 12000 },
  { id: 'B', name: 'Balkon', rows: 2, seatsPerRow: 10, tier: 1, price: 8000 }
] };

describe('best available seats', () => {
  it('picks adjacent seats in the front row, as close to the middle as possible', () => {
    expect(bestAvailable(map, new Set(), 2)).toEqual(['P-1-4', 'P-1-5']);
  });
  it('never spans an aisle and skips taken seats', () => {
    // Seats 1-4 of row 1 are taken, so 3 seats together in row 1 can only be 6-8 (5|6 is an aisle).
    const taken = new Set(['P-1-1', 'P-1-2', 'P-1-3', 'P-1-4']);
    expect(bestAvailable(map, taken, 3)).toEqual(['P-1-6', 'P-1-7', 'P-1-8']);
  });
  it('can be limited to one price and returns null when nothing fits', () => {
    expect(bestAvailable(map, new Set(), 2, 8000)?.every(id => id.startsWith('B-1-'))).toBe(true);
    const full = new Set(Array.from({ length: 2 }, (_, r) => Array.from({ length: 10 }, (_, s) => `B-${r + 1}-${s + 1}`)).flat());
    expect(bestAvailable(map, full, 1, 8000)).toBeNull();
  });
  it('lists price tiers and totals a selection', () => {
    expect(priceTiers(map)).toEqual([12000, 8000]);
    expect(seatsTotal(map, ['P-1-1', 'B-2-3'])).toBe(20000);
  });
});
