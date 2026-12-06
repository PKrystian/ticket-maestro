# TicketMaestro na Google Cloud: wdrożenie i limit kosztów

Docelowa architektura (zgodna z `docs/DEPLOYMENT.md`):

```
Przeglądarka ──► Cloud Run (React + Express, 1 kontener, min 0 / max 1)
                    ├─► Firebase Authentication (email/hasło)
                    └─► Cloud Firestore (baza)
Budżet 90 USD ──► Pub/Sub "budget-alerts" ──► Cloud Function "budget-guard" ──► odłącza rozliczenia
```

Pliki pomocnicze w tym folderze:

| Plik | Do czego |
| --- | --- |
| `cloudbuild.yaml` | Buduje obraz w Cloud Build z produkcyjną konfiguracją Firebase (bez emulatora) |
| `budget-guard/main.py` | Funkcja, która odcina rozliczenia, gdy koszt dojdzie do limitu |
| `budget-guard/requirements.txt` | Zależności tej funkcji |

Wszystkie komendy są w PowerShell i uruchamia się je z głównego folderu repozytorium `ticket-maestro`.

---

## 0. Czego potrzebujesz lokalnie

1. **Google Cloud CLI**: https://cloud.google.com/sdk/docs/install (instalator dla Windows). Po instalacji:
   ```powershell
   gcloud init
   ```
2. **Node.js 22+**: tylko do wgrania reguł Firestore przez Firebase CLI (`npx firebase-tools`).
3. Docker **nie jest potrzebny**, bo obraz buduje Cloud Build w chmurze.

> Możesz też zrobić wszystko w **Cloud Shell** (terminal w przeglądarce, ma już gcloud), ale wtedy komendy trzeba przepisać na bash, a pliki z `deploy/gcp` wgrać przez przycisk Upload.

---

## 1. Projekt i konto rozliczeniowe

1. Wejdź na https://console.cloud.google.com, aktywuj Free Trial (kredyt) i utwórz nowy projekt, np. `ticket-maestro-123`.
2. Ustaw zmienne (podmień wartości na swoje):
   ```powershell
   $PROJECT = "ticket-maestro-123"
   $REGION  = "europe-west1"
   gcloud config set project $PROJECT
   gcloud billing accounts list          # skopiuj ACCOUNT_ID (format XXXXXX-XXXXXX-XXXXXX)
   $BILLING = "XXXXXX-XXXXXX-XXXXXX"
   gcloud billing projects link $PROJECT --billing-account=$BILLING
   $PROJECT_NUMBER = gcloud projects describe $PROJECT --format="value(projectNumber)"
   ```
3. Włącz potrzebne API:
   ```powershell
   gcloud services enable run.googleapis.com artifactregistry.googleapis.com cloudbuild.googleapis.com firestore.googleapis.com identitytoolkit.googleapis.com cloudbilling.googleapis.com billingbudgets.googleapis.com pubsub.googleapis.com cloudfunctions.googleapis.com eventarc.googleapis.com
   ```
4. Nowe projekty budują przy użyciu domyślnego konta Compute, które często nie ma uprawnień. Nadaj mu je od razu, żeby uniknąć błędów buildu:
   ```powershell
   gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$PROJECT_NUMBER-compute@developer.gserviceaccount.com" --role="roles/cloudbuild.builds.builder"
   ```

---

## 2. Firebase (Auth + Firestore)

1. https://console.firebase.google.com → **Add project** → wybierz **istniejący** projekt GCP `ticket-maestro-123` (nie twórz nowego). Google Analytics możesz wyłączyć.
2. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable.**
3. **Build → Firestore Database → Create database** → tryb **Production**, lokalizacja `europe-west1`. Baza ma się nazywać `(default)`, bo tylko ona ma darmowy limit.
4. **Project settings (zębatka) → General → Your apps → ikona `</>` (Web)** → zarejestruj aplikację. Skopiuj z `firebaseConfig`:
   ```powershell
   $FB_API_KEY     = "AIza..."                        # apiKey
   $FB_AUTH_DOMAIN = "ticket-maestro-123.firebaseapp.com"   # authDomain
   ```
   (apiKey Firebase jest publiczny i trafia do przeglądarki, to nie jest sekret.)
5. Wgraj reguły (deny-all) i indeksy Firestore:
   ```powershell
   npx firebase-tools@15 login
   npx firebase-tools@15 deploy --only "firestore:rules,firestore:indexes" --project $PROJECT
   ```
   Indeksy budują się kilka minut. Postęp widać w Firestore → Indexes.

---

## 3. Konto serwisowe dla aplikacji

API potrzebuje tylko dostępu do Firestore (weryfikacja tokenów Firebase nie wymaga uprawnień IAM).

```powershell
gcloud iam service-accounts create ticket-maestro-runtime --display-name="TicketMaestro runtime"
$RUNTIME_SA = "ticket-maestro-runtime@$PROJECT.iam.gserviceaccount.com"
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$RUNTIME_SA" --role="roles/datastore.user"
```

---

## 4. Budowa obrazu

```powershell
gcloud artifacts repositories create ticket-maestro --repository-format=docker --location=$REGION
gcloud builds submit . --config deploy/gcp/cloudbuild.yaml --substitutions="_FIREBASE_API_KEY=$FB_API_KEY,_FIREBASE_AUTH_DOMAIN=$FB_AUTH_DOMAIN"
```

Build trwa około 5–10 minut. Cloud Build ma darmowy limit minut miesięcznie.

---

## 5. Wdrożenie na Cloud Run

```powershell
$IMAGE = "$REGION-docker.pkg.dev/$PROJECT/ticket-maestro/app:latest"
gcloud run deploy ticket-maestro --image $IMAGE --region $REGION --cpu 1 --memory 512Mi --min 0 --max 1 --concurrency 10 --port 8080 --service-account $RUNTIME_SA --set-env-vars "NODE_ENV=production,FIREBASE_PROJECT_ID=$PROJECT,EMAIL_MODE=simulation" --allow-unauthenticated
```

Na końcu dostaniesz URL, np. `https://ticket-maestro-abc123-ew.a.run.app`. Teraz:

1. Ustaw `WEB_ORIGIN` na ten adres:
   ```powershell
   $URL = gcloud run services describe ticket-maestro --region $REGION --format="value(status.url)"
   gcloud run services update ticket-maestro --region $REGION --update-env-vars "WEB_ORIGIN=$URL"
   ```
2. Firebase Console → **Authentication → Settings → Authorized domains → Add domain**: dodaj samą domenę bez `https://`, np. `ticket-maestro-abc123-ew.a.run.app`. Bez tego logowanie nie zadziała.
3. Sprawdź działanie: `$URL/healthz` powinno zwrócić `ok`, a `$URL/readyz` zwrócić `ready`.

### Pierwszy administrator i dane

- Skrypt `seed` celowo **nie działa** w chmurze, więc w produkcji nie ma kont demo ani wydarzeń.
- Zarejestruj się w aplikacji. Potem w Firestore Console → kolekcja `users` → Twój dokument → zmień pole `role` z `USER` na `ADMIN` (albo `MANAGER`). Wyloguj się i zaloguj ponownie.
- Wydarzenia tworzysz z UI jako MANAGER/ADMIN.

### Kolejne wdrożenia

Powtórz krok 4 (`gcloud builds submit ...`) i `gcloud run deploy ...` z kroku 5.

---

## 6. Zabezpieczenie kosztów: odcięcie chmury przy 90 USD

### Najpierw ważna rzecz o Free Trial

- Dopóki **nie klikniesz „Activate full account / Upgrade”**, Google nie obciąży Twojej karty. Gdy kredyt się skończy albo minie okres próbny, zasoby zostaną zatrzymane.
- Budżety w GCP **tylko powiadamiają**. Same z siebie nic nie wyłączają i działają z opóźnieniem (do kilku godzin). Prawdziwe odcięcie daje dopiero funkcja poniżej, która po przekroczeniu limitu **odłącza konto rozliczeniowe od projektu**. Właśnie dlatego limit ustawiamy na 90, a nie na 100 USD.
- **Ważne:** domyślnie budżet liczy koszt *po odjęciu kredytów*. W trialu wychodzi wtedy zawsze ~0 i alarm nigdy by nie zadziałał. Dlatego budżet tworzymy z `exclude-all-credits`, żeby liczył rzeczywiste zużycie.

### 6.1 Temat Pub/Sub

```powershell
gcloud pubsub topics create budget-alerts
```

### 6.2 Budżet 90 USD z powiadomieniami

```powershell
gcloud billing budgets create --billing-account=$BILLING --display-name="ticket-maestro-limit-90" --budget-amount=90USD --filter-projects="projects/$PROJECT" --credit-types-treatment=exclude-all-credits --threshold-rule=percent=0.5 --threshold-rule=percent=0.75 --threshold-rule=percent=0.9 --threshold-rule=percent=1.0 --notifications-rule-pubsub-topic="projects/$PROJECT/topics/budget-alerts"
```

- Waluta w `--budget-amount` musi być walutą konta rozliczeniowego. Jeśli konto jest w PLN, wpisz np. `--budget-amount=330PLN`.
- Maile przy progach 50/75/90/100% przychodzą do administratorów konta rozliczeniowego.
- To samo da się wyklikać: Billing → Budgets & alerts → Create budget. W sekcji **Credits** odznacz wszystkie kredyty, a w **Manage notifications** podłącz temat `budget-alerts`.

### 6.3 Konto serwisowe bezpiecznika

```powershell
gcloud iam service-accounts create budget-guard --display-name="Budget kill switch"
$GUARD_SA = "budget-guard@$PROJECT.iam.gserviceaccount.com"
# prawo do odłączania rozliczeń od projektu
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$GUARD_SA" --role="roles/billing.projectManager"
# prawo do wywołania funkcji przez trigger Pub/Sub (Eventarc)
gcloud projects add-iam-policy-binding $PROJECT --member="serviceAccount:$GUARD_SA" --role="roles/run.invoker"
```

### 6.4 Wdrożenie funkcji

Najpierw w trybie testowym (`DRY_RUN=true`, nic nie wyłącza):

```powershell
gcloud functions deploy budget-guard --gen2 --runtime=python312 --region=$REGION --source=deploy/gcp/budget-guard --entry-point=stop_billing --trigger-topic=budget-alerts --service-account=$GUARD_SA --trigger-service-account=$GUARD_SA --set-env-vars="TARGET_PROJECT_ID=$PROJECT,DRY_RUN=true"
```

### 6.5 Test

Wyślij fałszywe powiadomienie „koszt 100 przy limicie 90” (escapowanie `\"` jest potrzebne w Windows PowerShell 5.1):

```powershell
gcloud pubsub topics publish budget-alerts --message='{\"costAmount\": 100, \"budgetAmount\": 90, \"currencyCode\": \"USD\"}'
gcloud functions logs read budget-guard --gen2 --region=$REGION --limit=20
```

W logach powinna pojawić się linia `DRY_RUN: odłączyłbym rozliczenia...`.

Potem przełącz funkcję na tryb ostry:

```powershell
gcloud functions deploy budget-guard --gen2 --runtime=python312 --region=$REGION --source=deploy/gcp/budget-guard --entry-point=stop_billing --trigger-topic=budget-alerts --service-account=$GUARD_SA --trigger-service-account=$GUARD_SA --set-env-vars="TARGET_PROJECT_ID=$PROJECT,DRY_RUN=false"
```

*(Opcjonalnie)* Prawdziwy test: wyślij tę samą wiadomość jeszcze raz. W logach powinno być `Rozliczenia odłączone`, a aplikacja przestanie działać. Przywróć ją komendą:

```powershell
gcloud billing projects link $PROJECT --billing-account=$BILLING
```

Jeśli w logach pojawi się błąd `PERMISSION_DENIED`, dodaj kontu `budget-guard` rolę **Billing Account Administrator** na koncie rozliczeniowym (Billing → Account management → Add principal).

### Co się dzieje po odcięciu

- Cloud Run, Firestore, Cloud Build i reszta płatnych usług przestają działać, a aplikacja zwraca błędy.
- Dane w Firestore **nie znikają od razu**, ale Google może usuwać zasoby projektów długo pozostających bez rozliczeń. Żeby wrócić, podłącz konto rozliczeniowe ponownie (komenda wyżej).

---

## 7. Dodatkowe oszczędności i bezpieczeństwo

- `--max 1` i `--min 0` są już ustawione: aplikacja nie skaluje się w nieskończoność, a gdy nikt jej nie używa, nie kosztuje nic.
- **Nie uruchamiaj testów k6/JMeter na adres w chmurze.** To jedyny realny sposób, żeby szybko nabić koszty Firestore. Repo domyślnie blokuje zdalne cele (`ALLOW_REMOTE_LOAD_TESTS`).
- Artifact Registry: każdy build zostawia stary obraz (darmowe jest 0,5 GB). Co jakiś czas usuń stare wersje w konsoli albo ustaw *cleanup policy* w repozytorium `ticket-maestro`.
- Po zakończeniu projektu usuń cały projekt GCP: `gcloud projects delete $PROJECT`.
- Bieżące zużycie sprawdzisz w Billing → Reports (filtr: projekt, *bez* kredytów).

---

## 8. Testy obciążeniowe bez przekraczania budżetu

### Zasada: ciężkie testy lokalnie, w chmurze tylko krótkie pomiary

| Gdzie | Co uruchamiać | Koszt |
| --- | --- | --- |
| **Lokalnie** (Docker Compose / `pnpm dev`, emulatory) | wszystko: `oversale` (500 VU), `seats`, `stress`, `spike`, `soak`, `failure`, JMeter | **0 zł**, nic nie trafia do Google |
| **Chmura** (Cloud Run + prawdziwy Firestore) | `load`, `spike`, `soak`, mały `stress`, `purchase` z `AUTH_TOKEN` | centy za test, budżet chroni bezpiecznik |

Testy `oversale` i `seats` i tak działają tylko lokalnie, bo logują 500 użytkowników przez emulator Auth.

### Testy lokalne (darmowe)

```powershell
winget install k6 --source winget
pnpm install
pnpm dev                  # w osobnym terminalu; limiter zapytań jest tu wyłączony
pnpm perf:prepare
pnpm perf:check
pnpm perf:load
pnpm perf:oversale
```

Wyniki trafiają do `tests/performance/results/`. Szczegóły: `docs/ZAJECIA_TESTY_OBCIAZENIOWE.md`.

### Ile kosztuje test w chmurze

Przy budżecie liczy się głównie Firestore: przeglądanie katalogu to ok. 13 odczytów na zapytanie, a jedna iteracja testu `load` to ok. 28 odczytów.

- Darmowe dziennie: **50 tys. odczytów i 20 tys. zapisów** Firestore, 2 mln zapytań Cloud Run miesięcznie.
- Powyżej limitu: około 0,03–0,06 USD za 100 tys. odczytów.
- Ustawienia `--max 1 --concurrency 10` fizycznie ograniczają przepustowość. Nawet ciągłe maksymalne obciążenie przez godzinę to w najgorszym razie **kilka do ok. 10 USD**.
- Typowy test (2–10 min) to **od 0 do kilkudziesięciu centów**.

### Procedura testu w chmurze

1. **Dane:** w chmurze nie ma seeda. Utwórz kilka wydarzeń z UI jako MANAGER.
2. **Tymczasowo podnieś limit zapytań.** W produkcji jest 2000 zapytań na 15 minut z jednego IP, więc k6 z jednego laptopa dostałby same błędy 429:
   ```powershell
   gcloud run services update ticket-maestro --region europe-west1 --update-env-vars RATE_LIMIT_MAX=50000
   ```
3. **Uruchom test** z małymi parametrami i krótkim czasem:
   ```powershell
   $env:BASE_URL = "https://ticket-maestro-xxxx.a.run.app"
   $env:ALLOW_REMOTE_LOAD_TESTS = "true"
   $env:TARGET_VUS = "30"; $env:HOLD_DURATION = "2m"; $env:SUMMARY_NAME = "cloud-load-1"
   k6 run tests/performance/k6/load.js
   ```
   Inne przykłady:
   - `spike`: `$env:SPIKE_VUS="100"; $env:SPIKE_HOLD="1m"`
   - `soak`: `$env:VUS="20"; $env:DURATION="10m"`
   - `stress`: `$env:MAX_VUS="200"; $env:STRESS_TOP_DURATION="1m"`
4. **Testy z logowaniem** (`purchase`, `multi-event`) potrzebują prawdziwego tokenu Firebase, ważnego 1 godzinę. Użyj konta testowego, nie swojego głównego:
   ```powershell
   $body = @{ email = "test@twojadomena.pl"; password = "HASLO_TESTOWE"; returnSecureToken = $true } | ConvertTo-Json
   $env:AUTH_TOKEN = (Invoke-RestMethod -Method Post -Uri "https://identitytoolkit.googleapis.com/v1/accounts:signInWithPassword?key=$FB_API_KEY" -ContentType "application/json" -Body $body).idToken
   ```
5. **Przywróć limit zapytań** zaraz po testach:
   ```powershell
   gcloud run services update ticket-maestro --region europe-west1 --update-env-vars RATE_LIMIT_MAX=2000
   ```
6. **Sprawdź zużycie** po każdym teście. Alarm budżetu przychodzi z kilkugodzinnym opóźnieniem, więc nie czekaj na niego:
   - Firestore → **Usage** (prawie na bieżąco),
   - Billing → Reports (z opóźnieniem do doby).

### Twarde reguły

- Jeden test w chmurze ≤ 10 minut, potem kontrola zużycia.
- Nie zmieniaj `--max 1` na czas testów, bo to główny „ogranicznik” kosztów.
- Nie zostawiaj podniesionego `RATE_LIMIT_MAX` po testach.
- Nie zostawiaj `soak` na noc.
- Ustal sobie łączną pulę na testy chmurowe (np. 10–20 USD). Bezpiecznik z sekcji 6 i tak odetnie projekt przy 90 USD.
