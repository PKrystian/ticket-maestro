# TicketMaestro na Render + Firebase Spark (za darmo, bez karty)

## Jak to będzie zbudowane

```
Twój laptop (Docker) ──build──► Docker Hub (publiczny obraz, bez sekretów)
                                     │ pull
Przeglądarka ──► Render Free Web Service (React + Express w jednym kontenerze)
                    ├─► Firebase Authentication  ┐  plan Spark: bez karty,
                    └─► Cloud Firestore          ┘  po przekroczeniu limitu usługa staje, nic nie nalicza
```

| Usługa | Plan | Karta | Koszt |
| --- | --- | --- | --- |
| Render | Free Web Service | nie | 0 zł: 750 h/mies., usypia po 15 min bez ruchu |
| Firebase | Spark | nie | 0 zł: 50 tys. odczytów i 20 tys. zapisów Firestore dziennie |
| Docker Hub | Personal (free) | nie | 0 zł: publiczne repozytorium obrazu |

**Dlaczego obraz budujesz u siebie, a nie na Render:** Render przy budowaniu z repozytorium kopiuje pliki sekretów do kontekstu builda, a `Dockerfile` projektu robi `COPY . .`, więc klucz Firebase trafiłby do obrazu. Do tego trzeba by mieć własny fork repo. Gotowy obraz z Docker Hub omija oba problemy. Klucz trafia do Render tylko jako Secret File, czytany w czasie działania aplikacji.

Pliki w tym folderze:

| Plik | Do czego |
| --- | --- |
| `build-push.ps1` | Buduje obraz z produkcyjną konfiguracją Firebase, wypycha do Docker Hub i opcjonalnie odpala wdrożenie na Render |

Komendy uruchamiaj w PowerShell z głównego folderu repozytorium `ticket-maestro`, przy włączonym Docker Desktop.

---

## 1. Firebase w planie Spark

Utwórz **nowy** projekt Firebase. Nie używaj projektu Google Cloud z podpiętymi rozliczeniami.

1. https://console.firebase.google.com → **Create a project** → np. `ticket-maestro-pp`. Analytics możesz wyłączyć. Projekt startuje w planie **Spark**: nie klikaj „Upgrade to Blaze” i nie podawaj karty.
2. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable.**
3. **Build → Firestore Database → Create database** → (jeśli pyta o edycję: `Standard`) → lokalizacja `europe-central2` (Warszawa) lub `eur3` → tryb **Production**.
4. **Project settings → General → Your apps → `</>` (Web)** → zarejestruj aplikację i zanotuj:
   - `projectId` (np. `ticket-maestro-pp`),
   - `apiKey` (`AIza...`, publiczny).
5. **Project settings → Service accounts → Generate new private key.** Zapisz plik jako
   `$HOME\ticket-maestro-secrets\firebase-sa.json`, **poza** folderem repozytorium.
   - To **sekret** z pełnym dostępem do bazy. Nie wrzucaj go do repo, maila ani czatu.
   - Skrypt odmówi budowy, jeśli znajdzie klucz prywatny w folderze projektu.
6. Wgraj reguły (deny-all) i indeksy Firestore:
   ```powershell
   npx firebase-tools@15 login
   npx firebase-tools@15 deploy --only "firestore:rules,firestore:indexes" --project ticket-maestro-pp
   ```
   Indeksy budują się kilka minut (Firestore → Indexes).

---

## 2. Docker Hub: zbuduj i wypchnij obraz

1. Załóż darmowe konto na https://hub.docker.com (bez karty). Zanotuj nazwę użytkownika.
2. Zaloguj Dockera. Hasło lub token wpisujesz sam, w terminalu:
   ```powershell
   docker login
   ```
3. Zbuduj i wypchnij obraz:
   ```powershell
   .\deploy\render\build-push.ps1 -DockerHubUser TWOJ_LOGIN -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey "AIza..."
   ```
   Jeśli PowerShell blokuje skrypty:
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\deploy\render\build-push.ps1 -DockerHubUser TWOJ_LOGIN -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey AIza...
   ```
   Powstaje publiczny obraz `docker.io/TWOJ_LOGIN/ticket-maestro:latest`. Zawiera tylko kod aplikacji i publiczną konfigurację Firebase, bez sekretów.

---

## 3. Render: utworzenie usługi

1. Załóż konto na https://render.com (np. przez GitHub albo e-mail). **Nie dodawaj karty.**
2. **New → Web Service → Existing Image** → Image URL: `docker.io/TWOJ_LOGIN/ticket-maestro:latest` → Connect.
3. Ustawienia:
   - **Name:** `ticket-maestro`. Adres będzie `https://ticket-maestro-xxxx.onrender.com`, a dokładny pokaże Render.
   - **Region:** `Frankfurt (EU Central)`.
   - **Instance Type:** **Free**.
4. **Environment Variables** (Add Environment Variable):

   | Key | Value |
   | --- | --- |
   | `NODE_ENV` | `production` |
   | `FIREBASE_PROJECT_ID` | `ticket-maestro-pp` |
   | `EMAIL_MODE` | `simulation` |
   | `GOOGLE_APPLICATION_CREDENTIALS` | `/etc/secrets/firebase-sa.json` |
   | `WEB_ORIGIN` | `https://ticket-maestro-xxxx.onrender.com` (uzupełnisz po utworzeniu, gdy znasz adres) |

   `PORT` ustawia Render sam, a aplikacja go odczytuje.
5. **Secret Files → Add Secret File:**
   - Filename: `firebase-sa.json`
   - Contents: wklej **całą zawartość** pliku `$HOME\ticket-maestro-secrets\firebase-sa.json`.
6. **Advanced → Health Check Path:** `/healthz`.
7. **Deploy Web Service.** Po chwili usługa ma status *Live*. Skopiuj jej adres i popraw zmienną `WEB_ORIGIN` (Environment → Edit → Save), a Render wdroży ją ponownie.

---

## 4. Po pierwszym wdrożeniu

1. **Firebase Console → Authentication → Settings → Authorized domains → Add domain**: `ticket-maestro-xxxx.onrender.com` (bez `https://`). Bez tego logowanie nie zadziała.
2. Otwórz `https://ticket-maestro-xxxx.onrender.com/readyz`. Powinno zwrócić `{"status":"ready"}`.
3. **Pierwszy administrator:** zarejestruj się w aplikacji. Potem w Firebase Console → Firestore → kolekcja `users` → Twój dokument zmień `role` z `USER` na `ADMIN`. Wyloguj się i zaloguj ponownie.
4. W chmurze nie ma danych demo. Wydarzenia tworzysz z UI jako MANAGER/ADMIN.

---

## 5. Kolejne wersje aplikacji

**Jednorazowo:** w Render → usługa → **Settings → Deploy Hook** skopiuj adres. To też sekret: kto go zna, może uruchomić wdrożenie.

**Potem każda nowa wersja to jedno polecenie:**
```powershell
.\deploy\render\build-push.ps1 -DockerHubUser TWOJ_LOGIN -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey "AIza..." -DeployHookUrl "https://api.render.com/deploy/srv-...?key=..."
```

Bez `-DeployHookUrl` kliknij w panelu Render: **Manual Deploy → Deploy latest reference**.

Aktualizacja kodu z GitHuba przed buildem:
```powershell
git -C ticket-maestro pull
```

---

## 6. Jak to działa na co dzień

- **Działa całą dobę, bez Twojego laptopa**, i otworzysz ją z każdego urządzenia z internetem.
- **Usypianie:** po 15 minutach bez ruchu Render usypia aplikację. Pierwsze wejście potem trwa **do ok. minuty**, kolejne już normalnie.
- 750 darmowych godzin miesięcznie wystarcza na jedną usługę działającą cały miesiąc.
- **Nic nie zapłacisz:** Render i Firebase bez karty nie mają jak Cię obciążyć. Gdy przekroczysz limit, usługa zostaje wstrzymana, a nie rozliczona.
- Render może czasem zrestartować darmową instancję. Aplikacja nie trzyma stanu na dysku, więc nic się nie gubi, bo wszystko jest w Firestore.

---

## 7. Testy obciążeniowe

- **Pełne testy (k6, JMeter, oversale 500 VU) uruchamiaj lokalnie** (`pnpm dev` albo `docker compose up`). Są darmowe i to do nich projekt jest przygotowany.
- Darmowa instancja Render ma ułamek procesora, więc wynik testu w chmurze mówiłby głównie o limicie Render, a nie o aplikacji.
- Firebase Spark ma 50 tys. odczytów dziennie, a jedna iteracja testu `load` zużywa ok. 28 odczytów. Większy test zablokuje bazę do następnego dnia: bez kosztów, ale aplikacja przestanie działać. W chmurze rób więc najwyżej krótki test dymny (ok. 10–15 tys. odczytów):
  ```powershell
  $env:BASE_URL = "https://ticket-maestro-xxxx.onrender.com"
  $env:ALLOW_REMOTE_LOAD_TESTS = "true"
  $env:START_VUS = "5"; $env:TARGET_VUS = "5"; $env:HOLD_DURATION = "1m"; $env:SUMMARY_NAME = "render-smoke"
  k6 run tests/performance/k6/load.js
  ```
  Przed testem otwórz stronę raz w przeglądarce, żeby obudzić instancję.
- Zużycie sprawdzisz w Firebase Console → Firestore → **Usage**.

---

## 8. Rozwiązywanie problemów

| Objaw | Przyczyna / co zrobić |
| --- | --- |
| Logowanie: `auth/unauthorized-domain` | Dodaj domenę `onrender.com` w Firebase → Authorized domains (krok 4.1). |
| Log: `The file at /etc/secrets/firebase-sa.json does not exist` | Secret File nie trafił do usługi. Sprawdź nazwę (dokładnie `firebase-sa.json`) na dole zakładki **Environment**. Jeśli sekcji Secret Files tam nie ma, utwórz **Environment Group** z tym plikiem i podłącz ją do usługi (Environment → Linked Environment Groups). Potem **Manual Deploy**. |
| `/readyz` zwraca `not_ready` | Sprawdź Secret File `firebase-sa.json`, zmienną `GOOGLE_APPLICATION_CREDENTIALS` i `FIREBASE_PROJECT_ID`. Logi: Render → Logs. |
| Błąd o brakującym indeksie Firestore | Wgraj indeksy (krok 1.6) i poczekaj, aż się zbudują. |
| Aplikacja nagle zwraca błędy bazy | Przekroczony dzienny limit Firebase Spark. Wróci sama następnego dnia. |
| Render nie może pobrać obrazu (rate limit) | W Render → Settings → Image dodaj dane logowania Docker Hub (Registry Credential z tokenem Docker Hub). |
| Pierwsze wejście bardzo wolne | To normalne: instancja budzi się z uśpienia. |
