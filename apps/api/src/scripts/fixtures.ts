import type { SeatMap } from '@ticket-maestro/shared';

/** Hall used by the local seat-contention load test (`load-seat-event`): 10 rows x 20 seats = 200 seats. */
export const loadSeatMap: SeatMap = { stageLabel: 'SCENA', sections: [{ id: 'A', name: 'Sala', rows: 10, seatsPerRow: 20, tier: 0, aisles: [10] }] };

export const loadFixtures = {
  'load-oversale-event': { title: 'Eksperyment obciążeniowy — 10 biletów', description: 'Deterministyczne wydarzenie do lokalnego eksperymentu współbieżności rezerwacji.', days: 90, capacity: 10, price: 5000, seatMap: undefined },
  'load-seat-event': { title: 'Eksperyment obciążeniowy — miejsca numerowane', description: 'Deterministyczne wydarzenie z planem sali do lokalnego testu współbieżnego wyboru miejsc.', days: 95, capacity: 200, price: 6000, seatMap: loadSeatMap }
} as const;
export type LoadFixtureId = keyof typeof loadFixtures;
