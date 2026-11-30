# Database model

All collections are accessed by the Express API through Firebase Admin. `firestore.rules` denies direct browser reads and writes.

| Collection | Document ID | Important fields | Notes |
| --- | --- | --- | --- |
| `users` | Firebase Auth UID | `email`, `role`, `createdAt` | Role is server-resolved; self-registration writes `USER`. |
| `events` | Firestore ID | `title`, `titleNormalized`, `description`, `category`, `date`, `location`, `imageUrl`, `capacity`, `available`, `reserved`, `status`, `managerId`, optional `price` (grosze), optional `seatMap` (sections may carry their own `price`) | One document per event; capacity 10–20,000. With `seatMap` (sections × rows × seats, max 5,000 seats) capacity equals the seat count. |
| `events/{id}/seats` | Seat ID `SECTION-ROW-SEAT` | `reservationId`, `userId`, `status` (`HELD`/`SOLD`), `expiresAt` (holds only) | Seat lock. Exists only while the seat is held or sold, so reading the plan costs one read per taken seat. |
| `reservations` | Firestore ID | `eventId`, `eventTitle`, `eventDate`, `userId`, `quantity`, `status`, `ticketIds`, `emailStatus`, `idempotencyKey`, `expiresAt`, `unitPrices`, `totalPrice` (grosze), optional `seats`/`seatLabels` | Quantity 1–5 (= number of seats for seated events). Unpaid holds become `EXPIRED` after `expiresAt`. User listing is capped at 100 most recent records. |
| `idempotencyKeys` | SHA-256 of `uid:key` | `userId`, `reservationId`, `eventId`, `quantity` | Raw keys are not used as document IDs. Records are retained to protect retries. |
| `tickets` | Random UUID | `reservationId`, `eventId`, `ownerId`, unique `code`, `status`, optional `seat`/`seatLabel`, `price` | Created only after simulated checkout succeeds. |
| `emailJobs` | Reservation ID | `status`, `attempts`, `retryVersion`, `nextAttemptAt`, `leaseUntil`, `lastError` | Transactional outbox for asynchronous delivery/retry. |

## Invariants

- `0 <= available <= capacity` and `reserved = capacity - available` for a healthy event.
- Reserving `q` requires `available >= q`; one Firestore transaction creates the reservation and moves `(available, reserved)` by `(-q, +q)`.
- A confirmed reservation has a unique ticket code per ticket; tickets are not pre-created for unsold capacity.
- Cancellation marks the reservation before releasing inventory in the same transaction. Repeated cancellation returns the existing cancelled record.
- Event capacity cannot be reduced below reserved tickets. An event cannot be deleted or moved to cancelled status while it has pending/confirmed reservations.
- A Firestore idempotency record binds the user, event, quantity and seat set to the original reservation.
- A seat belongs to at most one active reservation: the reservation transaction reads the event counter and the requested seat locks together, fails with `SEATS_TAKEN` if any lock is active (`SOLD`, or `HELD` with a future `expiresAt`), and otherwise writes the locks, the reservation and the counter in one commit. Concurrent attempts on the same seat contend on the same documents, so Firestore lets only one commit.
- Locks always match the counter: cancellation, failed checkout, expiry and takeover of an expired hold delete the reservation's locks and release `quantity` in the same transaction; checkout turns `HELD` locks into `SOLD`.
- A seat-map change is rejected while the event has pending/confirmed reservations.

## Indexes

`firestore.indexes.json` lists event catalog, organizer, reservation, ticket, and outbox composites. Emulator queries do not validate production index requirements, so deploy indexes to a non-production Firebase project and verify the actual query plans before production use. Firestore may suggest additional indexes for combinations introduced by future filters.

## Local setup

The Firebase emulator project ID is `ticket-maestro-local`. Auth listens on 9099 and Firestore on 8081. `pnpm dev` and Docker Compose seed three demo users and a small event list. `pnpm seed:load-users`, `pnpm reset:oversale`, `pnpm reset:seats`, and `pnpm seed:large` are explicit local-only actions. The seed gives numbered seating to Jazz nad Wartą, Design Systems Meetup, Kino pod gwiazdami, Startup Summit and the `load-seat-event` fixture (10 × 20 seats); `--large` gives it to the generated 80- and 500-seat events. Untouched events from an older seed are upgraded in place. Seed scripts require both emulator host variables and refuse to write to a cloud project.
