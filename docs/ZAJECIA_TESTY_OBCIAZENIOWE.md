# Testy obciążeniowe na zajęciach — instrukcja krok po kroku

Wszystko działa **wyłącznie lokalnie** (emulatory Firebase + API na `localhost`). Skrypty k6 odmawiają uruchomienia na zdalnym adresie bez `ALLOW_REMOTE_LOAD_TESTS=true` — na zajęciach tego nie używamy.

## 0. Raz, przed zajęciami

1. Java 21 (wymagana przez emulatory Firebase) i Node 22.
2. k6: `brew install k6` (macOS) albo instalator z https://grafana.com/docs/k6/latest/set-up/install-k6/.
3. `pnpm install`.
4. (opcjonalnie, do testów e2e) `pnpm exec playwright install chromium`.

## 1. Start aplikacji

```bash
pnpm dev
```

Nie uruchamiaj jednocześnie `docker compose up` (konflikt portów 4000/9099/8081). `pnpm dev` wyłącza lokalnie limit zapytań (`RATE_LIMIT_MAX=0`) — bez tego k6 (jedno IP dla wszystkich wirtualnych użytkowników) po chwili dostawałby same odpowiedzi 429 i mierzylibyśmy limiter, a nie aplikację.

## 2. Przygotowanie danych (w drugim terminalu)

```bash
pnpm perf:prepare
pnpm perf:check
```

`perf:prepare` tworzy 500 kont `load-0001…load-0500@ticketmaestro.local`, zeruje wydarzenie „10 biletów” (`load-oversale-event`) i salę 200 miejsc (`load-seat-event`) oraz zeruje metryki API. `perf:check` niczego nie zmienia — tylko sprawdza, czy wszystko jest gotowe, i podpowiada, co poprawić.

**Przed każdym powtórzeniem** testu `oversale` lub `seats` uruchom ponownie `pnpm perf:prepare` (albo samo `pnpm reset:oversale` / `pnpm reset:seats`).

## 3. Scenariusze

| Komenda | Co sprawdza | Poprawny wynik |
| --- | --- | --- |
| `pnpm perf:load` | przeglądanie katalogu, szczegóły, dostępność (20 → 50 VU) | progi p95/p99 z `PERFORMANCE_TESTING.md` |
| `pnpm perf:stress` | degradacja przy 20 → 500 VU | gdzie rośnie p95 i pojawiają się błędy |
| `pnpm perf:spike` | nagły skok do 300 VU | czy aplikacja wraca do normy |
| `pnpm perf:oversale` | 500 osób walczy o 10 biletów | dokładnie 10 × 201, 490 × 409, licznik 0/10 |
| `pnpm perf:seats` | 200 osób walczy o 20 konkretnych miejsc | dokładnie 20 × 201, reszta 409 `SEATS_TAKEN`, blokady = licznik |
| `pnpm perf:multi-event` | rezerwacje + anulowania na kilku wydarzeniach | stan dostępności wraca do początkowego |
| `pnpm perf:purchase` | rezerwacja → zakup testowy → bilety → e-mail | wszystkie zakupy potwierdzone |
| `pnpm perf:soak` | 40 VU przez 20 min | brak dryfu opóźnień i błędów |

Liczbę użytkowników zmieniasz zmiennymi, np. `VUS=300 pnpm perf:seats`. Nazwę raportu: `SUMMARY_NAME=seats-grupa1 pnpm perf:seats`.

## 4. Wyniki

- k6 zapisuje podsumowanie JSON w `tests/performance/results/<nazwa>.json` — dołącz je do sprawozdania; w raporcie podawaj tylko liczby z tych plików.
- Metryki serwera: `http://localhost:8080/metrics`. Najciekawsze:
  - `ticketmaestro_http_request_duration_ms` — histogram czasów odpowiedzi per endpoint,
  - `ticketmaestro_api_errors_total{code="SEATS_TAKEN"}` / `INSUFFICIENT_INVENTORY` — ile razy ktoś przegrał wyścig,
  - `ticketmaestro_tx_attempts_total` vs `tx_commits_total + tx_failures_total` — różnica to ponowienia transakcji Firestore wywołane rywalizacją o ten sam dokument (licznik wydarzenia / miejsce).
- Metryki są liczone od startu API lub od `pnpm perf:prepare` (który je zeruje) — zapisz je od razu po teście.

## 5. Na co zwrócić uwagę w sprawozdaniu

- Każda rezerwacja na to samo wydarzenie zapisuje jeden dokument licznika — to celowe wąskie gardło (spójność ważniejsza niż przepustowość); widać je w ponowieniach transakcji i w czasie odpowiedzi `POST /api/events/:id/reservations` przy dużej liczbie VU.
- Emulator Firestore nie odzwierciedla wydajności produkcyjnego Firestore — wyniki opisują aplikację na emulatorze na danym komputerze.
