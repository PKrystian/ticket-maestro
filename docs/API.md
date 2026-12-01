# REST API

The full OpenAPI document is [`apps/api/openapi.json`](../apps/api/openapi.json) and is served at `/openapi.json`. API routes are under `/api`. Authenticated endpoints require `Authorization: Bearer <Firebase ID token>`.

## Main endpoints

| Method | Path | Access | Purpose |
| --- | --- | --- | --- |
| `POST` | `/auth/profile` | Authenticated | Create the server-owned default `USER` profile if missing. |
| `GET` | `/me` | Authenticated | Return user ID, email, and current Firestore role. |
| `GET` | `/events` | Public | Prefix search, category, date range, sort, cursor page (max 48). |
| `GET` | `/events/:id` | Public | Published event detail. |
| `GET` | `/events/:id/availability` | Public | Current capacity and authoritative available counter. |
| `POST` | `/events` | Manager/admin | Create event. |
| `PUT` / `DELETE` | `/events/:id` | Owner-manager/admin | Update or delete with reservation safeguards. |
| `GET` | `/manager/events` | Manager/admin | Cursor-page manager-owned events; admin sees all. |
| `GET` | `/manager/events/:id/stats` | Owner manager or admin | Reservations, tickets and simulated revenue per status (count/sum aggregations) and, for seated events, sold/held seat IDs. |
| `GET` | `/events/:id/seats` | Public | Hall plan (`seatMap`) and `taken` seat IDs for numbered-seating events; 404 `SEAT_MAP_NOT_FOUND` otherwise. |
| `POST` | `/events/:id/reservations` | Authenticated | Reserve `{ quantity: 1–5 }` (general admission) or `{ seats: ["P-3-12", …] }` (1–5 seats, numbered seating); requires `Idempotency-Key`. A taken seat returns 409 `SEATS_TAKEN` with `details.seats`. |
| `GET` | `/reservations` | Authenticated | Own most recent reservations. |
| `POST` | `/reservations/:id/checkout` | Owner | Simulated purchase verification. |
| `POST` | `/reservations/:id/cancel` | Owner | Cancel an eligible reservation atomically. |
| `GET` | `/reservations/:id/tickets` | Owner | Ticket details for confirmed purchase. |
| `POST` | `/reservations/:id/email/retry` | Owner | Retry confirmation email and return delivery state. |
| `GET` | `/admin/stats` | Admin | Live dashboard metrics. |

An insufficient inventory or invalid state returns `409`. Quantity/schema errors return `400`; ownership is checked server-side. A reservation response is `201` on creation and `200` for a valid idempotent replay. The replay must match the original event and quantity.

## Cursor pagination

The event endpoints accept `page`, `pageSize`, and an opaque `cursor`. First request page 1 without a cursor. When `hasMore` is true, pass `nextCursor` into the next request and increment `page`. A previous page uses the cursor saved for that page by the client. The Firestore query starts after that document rather than reading and discarding every preceding document.

## Email and purchase state

Checkout does not charge a payment method. It confirms tickets and queues an outbox job in the same transaction. `emailStatus` can be `QUEUED`, `SENT`, `SIMULATED`, or `FAILED`. `SENT` means SMTP accepted the message; it does not prove recipient delivery. `SIMULATED` means no SMTP send occurred. Local Docker connects SMTP to Mailpit. In production an optional Cloud Tasks queue calls a single authenticated worker endpoint; without Cloud Tasks the owner can trigger a retry from the confirmation view.

## Health and test-only routes

- `/healthz`: process liveness.
- `/readyz`: Firestore readiness.
- `/metrics`: Prometheus-format counters (requests, latency histograms, error codes, transaction retries); off in production unless `METRICS_ENABLED=true`. `POST /metrics/reset` (non-production) zeroes them.
- `PUT /api/admin/failure-injection`: available only when `ENABLE_FAILURE_INJECTION=true` and the process is not production; requires admin. Modes are `none`, `latency`, or `error`.
- `/api/internal/email-jobs/:id`: registered only when the complete optional Cloud Tasks configuration is present; verifies the Cloud Tasks OIDC service account before processing.

## Prices

Prices are integers in grosze. `price` on the event is the ticket price (and the default for seat sections); `seatMap.sections[].price` overrides it per section. A new reservation stores `unitPrices` and `totalPrice`, and each ticket stores its `price`. Payment stays a simulated verification step — no payment data is collected.

## Numbered seating and holds

Events with a `seatMap` sell specific seats (ID format `SECTION-ROW-SEAT`, e.g. `P-3-12`); other events keep the ticket pool. Sending the wrong body type returns 400 `SEATS_REQUIRED` / `SEATS_NOT_SUPPORTED`; seats outside the plan return 400 `INVALID_SEATS`.

Every new reservation carries `expiresAt` (default 10 minutes, `RESERVATION_HOLD_SECONDS` overrides it). After that moment the hold is released: checkout returns 409 `RESERVATION_EXPIRED`, the reservation becomes `EXPIRED`, and the tickets/seats return to the pool. There is no background timer (on Cloud Run the CPU is throttled between requests and an idle service has no instance). Expired holds are released on demand, inside transactions: `reserve()` takes over a requested seat whose hold expired and, when the pool is short, releases up to 20 expired holds of that event before answering; `GET /events/:id/availability` does the same when fewer than 5 tickets look available; `GET /reservations` expires the caller's own holds (best effort — a failure there never fails the list); event update/delete and organizer stats release the event's expired holds first, so an abandoned hold never blocks the organizer or shows as "waiting for payment". Cost note: while an event shows fewer than 5 free tickets, each availability poll adds one small query for expired holds (one read when there are none).

Numeric settings (`PORT`, `SMTP_PORT`, `RATE_LIMIT_MAX`, `RESERVATION_HOLD_SECONDS` 60–3600) are validated at startup: a malformed value stops the API instead of becoming `NaN`.

