==============================================================================
 TicketMaestro - wdrozenie w chmurze (Render + Firebase Spark)
 Stan na: 2026-12-06 | galaz: develop-cloud
==============================================================================

Spis tresci
  1. Ogolne zalozenia
  2. Co gdzie dziala
  3. Jak przeplywa zadanie
  4. Konfiguracja uslug (zmienne, sekrety, ustawienia)
  5. Jak postawic projekt od zera
  6. Jak wdrozyc nowa wersje
  7. Konta i role
  8. Limity darmowych planow i maksymalny ruch
  9. Testy obciazeniowe - zasady
 10. Koszty
 11. Znane ograniczenia i rozwiazywanie problemow
 12. Alternatywne wdrozenia (GCP, Azure)


------------------------------------------------------------------------------
1. OGOLNE ZALOZENIA
------------------------------------------------------------------------------

Skladniki:
  - Render (Free Web Service)  - uruchamia kontener z aplikacja (React + API)
  - Docker Hub                 - przechowuje gotowy obraz aplikacji
  - Firebase (plan Spark)      - logowanie (Authentication) i baza (Firestore)
  - GitHub                     - kod zrodlowy i skrypty wdrozeniowe


------------------------------------------------------------------------------
2. CO GDZIE DZIALA
------------------------------------------------------------------------------

  Przegladarka uzytkownika
        |
        |  HTTPS
        v
  +--------------------------------------------------+
  | Render - Free Web Service "ticket-maestro-latest"|      region: Frankfurt
  |  kontener Docker (Node.js 24):                   |
  |   - serwuje frontend React (pliki statyczne)     |
  |   - API Express pod /api                         |
  +--------------------------------------------------+
        |  obraz pobierany przy wdrozeniu
        |<-------------- Docker Hub: docker.io/czarekmm/ticket-maestro
        |
        |  Firebase Admin SDK (klucz konta serwisowego)
        v
  +--------------------------------------------------+
  | Firebase - projekt "maestro-3f7d7", plan Spark   |
  |   - Authentication (email/haslo)                 |
  |   - Cloud Firestore (default), europe-central2   |
  +--------------------------------------------------+
        ^
        |  logowanie bezposrednio z przegladarki (Firebase JS SDK)
  Przegladarka uzytkownika

Gdzie co lezy:

  Element                    | Miejsce
  ---------------------------+-----------------------------------------------
  Kod zrodlowy               | GitHub: PKrystian/ticket-maestro, galaz develop-cloud
  Skrypty i instrukcje       | deploy/render, deploy/azure, deploy/gcp
  Obraz aplikacji            | Docker Hub: czarekmm/ticket-maestro (publiczny,
                             | bez sekretow; tagi: latest + data builda)
  Uruchomiona aplikacja      | Render, usluga ticket-maestro-latest
  Uzytkownicy (logowanie)    | Firebase Authentication, projekt maestro-3f7d7
  Dane (wydarzenia,          | Cloud Firestore, baza (default)
  rezerwacje, bilety, role)  |
  Reguly i indeksy bazy      | firestore.rules, firestore.indexes.json (w repo)
  Klucz konta serwisowego    | NIE w repo. Lokalnie: $HOME\ticket-maestro-secrets\
                             | firebase-sa.json; na Render: Secret File
                             | /etc/secrets/firebase-sa.json

Wazne zasady bezpieczenstwa:
  - Reguly Firestore blokuja caly bezposredni dostep z przegladarki
    (deny-all). Do bazy siega wylacznie API przez Admin SDK.
  - Role (USER / MANAGER / ADMIN) sa w dokumencie users/{uid} i API czyta je
    przy kazdym zadaniu. Klient nie moze sam nadac sobie roli.
  - Firebase apiKey w frontendzie jest publiczny z zalozenia (to identyfikator,
    nie haslo).
  - Klucz konta serwisowego daje pelny dostep do bazy: nigdy nie commitowac,
    nie wysylac mailem/czatem. Repo ignoruje: secrets/, firebase-sa*.json,
    *service-account*.json (.gitignore i .dockerignore).


------------------------------------------------------------------------------
3. JAK PRZEPLYWA ZADANIE
------------------------------------------------------------------------------

  1. Uzytkownik otwiera strone -> Render wybudza kontener (jesli spal) ->
     Express zwraca index.html i pliki JS/CSS.
  2. Logowanie/rejestracja -> przegladarka rozmawia bezposrednio z Firebase
     Authentication i dostaje token (ID token).
  3. Kazde wywolanie /api/... niesie token w naglowku Authorization.
     API weryfikuje token (Admin SDK) i czyta role z users/{uid}.
  4. API czyta/zapisuje Firestore. Rezerwacje i anulowania ida w transakcjach
     Firestore (licznik miejsc + rezerwacja zmieniaja sie atomowo).
  5. E-maile z potwierdzeniem sa w trybie SIMULATION - nic nie jest wysylane.


------------------------------------------------------------------------------
4. KONFIGURACJA USLUG
------------------------------------------------------------------------------

Render -> usluga ticket-maestro-latest
  Typ:                Web Service, Existing Image
  Obraz:              docker.io/czarekmm/ticket-maestro:latest
  Region / plan:      Frankfurt (EU Central) / Free
  Health Check Path:  /healthz
  Environment Variables:
    NODE_ENV                        = production
    FIREBASE_PROJECT_ID             = maestro-3f7d7
    EMAIL_MODE                      = simulation
    GOOGLE_APPLICATION_CREDENTIALS  = /etc/secrets/firebase-sa.json
    WEB_ORIGIN                      = https://ticket-maestro-latest.onrender.com
  Secret File:
    firebase-sa.json  (tresc klucza konta serwisowego Firebase)
    Jesli w zakladce Environment nie ma sekcji Secret Files: Environment Group
    z tym plikiem, podlaczona do uslugi.
  PORT ustawia Render sam; aplikacja go odczytuje.

Firebase -> projekt maestro-3f7d7 (plan Spark)
  Authentication:     Email/Password wlaczone
  Authorized domains: ticket-maestro-latest.onrender.com (oraz domyslne)
  Firestore:          baza (default), europe-central2, tryb production
  Reguly i indeksy:   wgrane z repo (firebase deploy, patrz pkt 5)

Obraz (budowany lokalnie, deploy/render/build-push.ps1) - zmienne builda:
  VITE_FIREBASE_API_KEY, VITE_FIREBASE_AUTH_DOMAIN, VITE_FIREBASE_PROJECT_ID
  VITE_FIREBASE_AUTH_EMULATOR_URL = (puste - produkcja bez emulatora)


------------------------------------------------------------------------------
5. JAK POSTAWIC PROJEKT OD ZERA
------------------------------------------------------------------------------

Pelna instrukcja krok po kroku: deploy/render/INSTRUKCJA_RENDER.md
Skrot:

  Wymagane: Docker Desktop, Node.js 22+, konta: Firebase (Google), Docker Hub,
  Render. Zadne nie wymaga karty.

  A. Firebase (console.firebase.google.com)
     1. Nowy projekt (zostaje na planie Spark - nie klikac "Upgrade").
     2. Authentication -> Sign-in method -> Email/Password -> Enable.
     3. Firestore Database -> Create database -> europe-central2 -> production.
     4. Project settings -> Your apps -> Web (</>) -> zapisac apiKey i projectId.
     5. Project settings -> Service accounts -> Generate new private key ->
        zapisac POZA repo, np. $HOME\ticket-maestro-secrets\firebase-sa.json
     6. Z katalogu repo:
          npx firebase-tools@15 login
          npx firebase-tools@15 deploy --only "firestore:rules,firestore:indexes" --project <PROJECT_ID>

  B. Obraz -> Docker Hub
          docker login
          .\deploy\render\build-push.ps1 -DockerHubUser <login> -FirebaseProjectId <PROJECT_ID> -FirebaseApiKey "<apiKey>"

  C. Render (render.com)
     New -> Web Service -> Existing Image -> docker.io/<login>/ticket-maestro:latest
     -> Free, Frankfurt -> zmienne i Secret File jak w pkt 4 -> Deploy.
     Po starcie: dopisac WEB_ORIGIN = adres uslugi.

  D. Firebase -> Authentication -> Settings -> Authorized domains -> dodac
     domene <nazwa>.onrender.com

  E. Sprawdzenie:
          https://<adres>/healthz  -> {"status":"ok"}
          https://<adres>/readyz   -> {"status":"ready"}  (polaczenie z Firestore)

  F. Pierwszy admin: zarejestrowac sie w aplikacji, potem w Firestore
     users/{uid}.role = "ADMIN"; wylogowac i zalogowac ponownie.
     W chmurze nie ma danych demo (seed dziala tylko na emulatorach).


------------------------------------------------------------------------------
6. JAK WDROZYC NOWA WERSJE
------------------------------------------------------------------------------

  1. git pull (albo zmiany lokalne) na galezi, ktora chcesz wdrozyc.
  2. .\deploy\render\build-push.ps1 -DockerHubUser czarekmm -FirebaseProjectId maestro-3f7d7 -FirebaseApiKey "<apiKey>"
     Opcjonalnie -DeployHookUrl "<Render -> Settings -> Deploy Hook>" -
     wtedy Render wdrozy nowa wersje sam. Deploy Hook to sekret.
  3. Bez Deploy Hooka: Render -> Manual Deploy -> Deploy latest reference.
  4. Jesli zmienil sie firestore.indexes.json albo firestore.rules:
     npx firebase-tools@15 deploy --only "firestore:rules,firestore:indexes" --project maestro-3f7d7

  Skrypt przerywa prace, jesli w repo lezy plik z kluczem prywatnym
  (obraz na Docker Hub jest publiczny).


------------------------------------------------------------------------------
7. KONTA I ROLE
------------------------------------------------------------------------------

  - Rejestracja w aplikacji zawsze tworzy role USER.
  - MANAGER / ADMIN nadaje sie recznie w Firestore: users/{uid}.role.
  - Istnieje konto testowe administratora: admin@ticketmaestro.test
    (haslo przekazane poza repozytorium). Aplikacja jest publiczna -
    przed szerszym udostepnieniem zmien je na silne albo usun konto.
  - W bazie sa 3 wydarzenia testowe (w tym jedno z miejscami numerowanymi).


------------------------------------------------------------------------------
8. LIMITY DARMOWYCH PLANOW I MAKSYMALNY RUCH
------------------------------------------------------------------------------

8.1 Twarde limity (z dokumentacji dostawcow, stan na grudzien 2026)

  Render - Free Web Service
    - 750 godzin pracy instancji miesiecznie na konto. Uspiona usluga ich nie
      zuzywa. Jedna usluga dzialajaca non stop zuzywa ok. 744 h/mies., wiec sie
      miesci. Po wyczerpaniu godzin Render wstrzymuje darmowe uslugi do
      poczatku kolejnego miesiaca.
    - Uspienie po 15 min bez ruchu, wybudzenie do ok. 1 minuty.
    - Jedna instancja, maly przydzial CPU i 512 MB RAM (aktualne wartosci:
      render.com/docs/free). Render moze zrestartowac instancje w dowolnym
      momencie; aplikacja nie trzyma stanu na dysku, wiec nic nie ginie.
    - Miesieczny przydzial transferu wychodzacego dla planu darmowego (stan
      zuzycia: Render -> Billing).

  Firebase Spark - Cloud Firestore (dziennie, reset ok. polnocy czasu
  pacyficznego = ok. 09:00 czasu polskiego zimowego)
    - 50 000 odczytow dokumentow / dzien
    - 20 000 zapisow / dzien
    - 20 000 usuniec / dzien
    - 1 GiB danych, 10 GiB transferu / miesiac
    Po przekroczeniu: operacje na bazie zwracaja blad do resetu. Nic nie jest
    naliczane, ale aplikacja przestaje dzialac (API zwraca 500, /readyz 503).

  Firebase Authentication
    - 100 nowych kont na godzine z jednego adresu IP (rejestracja).

  Sama aplikacja (kod)
    - Limit 2000 zadan na 15 minut na klienta dla /api (RATE_LIMIT_MAX).
      Ponad limit API zwraca HTTP 429 i NIE dotyka bazy. Uwaga: patrz pkt 11 -
      na Render "klientem" jest obecnie adres posrednika Cloudflare, nie
      uzytkownika.
    - Rezerwacja: 1-5 biletow na zadanie.
    - Strona glowna i pliki JS/CSS nie sa objete limitem i nie czytaja bazy.

8.2 Ile kosztuja operacje w bazie (szacunek z kodu)

  Operacja                                   | odczyty | zapisy
  -------------------------------------------+---------+--------
  Lista wydarzen (strona 9 pozycji)          | ok. 10  |   0
  Szczegoly wydarzenia + dostepnosc          | ok. 3-4 |   0
  Kazde zadanie zalogowanego uzytkownika     |  +1     |   0   (odczyt roli)
  Rezerwacja                                 | ok. 4-6 | ok. 3-4
  Zakup (checkout) z biletami                | ok. 3   | ok. 4-8
  Pelna sciezka: przegladanie -> rezerwacja  | ok. 25  | ok. 10
    -> zakup -> bilety                       |         |

8.3 Maksymalny ruch, ktory aplikacja powinna obsluzyc

  Na dobe (ograniczenie: dzienny limit Firestore):
    - ok. 5 000 wyswietlen listy wydarzen dziennie, albo
    - ok. 2 000 pelnych zakupow (przegladanie + rezerwacja + zakup) dziennie,
    - w praktyce mieszanka obu; liczy sie suma odczytow (50 tys.).

  Na 15 minut (ograniczenie: limit zadan aplikacji):
    - 2 000 zadan API na klienta (obecnie wspolny dla uzytkownikow laczacych
      sie przez ten sam wezel Cloudflare - pkt 11).

  Na sekunde (ograniczenie: pojedyncza, mala instancja Render):
    - NIE ZMIERZONE. Darmowa instancja ma ulamek procesora, wiec przy
      kilkudziesieciu rownoczesnych uzytkownikach czasy odpowiedzi beda rosly,
      a zadania beda sie kolejkowac. Wiarygodna liczbe da tylko pomiar
      (pkt 9) - nie podawac wartosci bez zapisanego wyniku testu.

  Przyklad: 20 000 zadan do /api w krotkim czasie z jednego komputera
    - pierwsze ok. 2 000 zostanie obsluzone, reszta dostanie HTTP 429 (limit
      aplikacji) - baza nie ucierpi,
    - gdyby te 20 000 zadan rozlozyc w czasie tak, by ominac limit 429, to
      przy ok. 10 odczytach na zadanie dzienny limit Firestore (50 tys.)
      skonczy sie po ok. 5 000 zadan - od tego momentu baza zwraca bledy do
      nastepnego resetu,
    - Render nie odcina uslugi za liczbe zadan; przy przeciazeniu instancja
      odpowiada wolno, moze przekraczac limity czasu albo zostac zrestartowana.


------------------------------------------------------------------------------
9. TESTY OBCIAZENIOWE - ZASADY
------------------------------------------------------------------------------

  - Pelne testy (k6, JMeter, oversale 500 VU, stress, soak) uruchamiac
    LOKALNIE: "pnpm dev" albo "docker compose up". Darmowe, bez limitow,
    zgodne z docs/PERFORMANCE_TESTING.md.
  - Testy na adres w chmurze tylko swiadomie (ALLOW_REMOTE_LOAD_TESTS=true)
    i malym ruchem - kazdy test zuzywa dzienny limit Firestore wspolny z
    prawdziwymi uzytkownikami.
  - Bezpieczny test dymny (ok. 10-15 tys. odczytow):
        $env:BASE_URL = "https://ticket-maestro-latest.onrender.com"
        $env:ALLOW_REMOTE_LOAD_TESTS = "true"
        $env:START_VUS = "5"; $env:TARGET_VUS = "5"; $env:HOLD_DURATION = "1m"
        $env:SUMMARY_NAME = "render-smoke"
        k6 run tests/performance/k6/load.js
    Przed testem obudzic instancje (otworzyc strone).
  - Pomiar samej przepustowosci Render bez zuzywania bazy: obciazac /healthz
    (nie czyta Firestore, nie jest objety limitem 429).
  - Zuzycie bazy: Firebase -> Firestore -> Usage.
  - Czasy odpowiedzi po stronie serwera (uzupelnienie wynikow k6):
    1. Render -> Environment: METRICS_ENABLED = true -> Save (restart).
    2. W osobnym terminalu, PRZED testem:
           node tests/performance/metrics-diff.mjs https://ticket-maestro-latest.onrender.com
       (lub "pnpm perf:metrics <adres>"). Skrypt robi migawke /metrics.
    3. Uruchomic test k6, po jego zakonczeniu nacisnac Enter.
    4. Wynik: dla kazdego endpointu liczba zapytan, req/s, srednia, p50/p95/p99
       (szacowane z przedzialow histogramu), statusy HTTP, kody bledow API
       i ponowienia transakcji Firestore. Zapis w tests/performance/results/.
    Liczniki zyja w pamieci procesu - uspienie/restart Render je zeruje
    (skrypt to wykrywa i ostrzega). Tryb reczny: "snapshot <plik> <adres>"
    przed i po, potem "diff <przed> <po>". Endpoint /metrics jest publiczny,
    wiec po testach ustawic METRICS_ENABLED z powrotem na false.
    Porownanie: k6 = czas u uzytkownika (siec + kolejka + serwer),
    metrics-diff = czas pracy samej aplikacji, Render -> Metrics = CPU/RAM.


------------------------------------------------------------------------------
10. KOSZTY
------------------------------------------------------------------------------

  Usluga        | Plan              | Karta | Koszt
  --------------+-------------------+-------+------
  Render        | Free (Hobby)      | nie   | 0 zl
  Firebase      | Spark             | nie   | 0 zl
  Docker Hub    | Personal (free)   | nie   | 0 zl
  GitHub        | Free              | nie   | 0 zl

  Bez podpietej karty zadna z uslug nie moze nic naliczyc - po przekroczeniu
  limitu usluga jest wstrzymywana, a nie rozliczana. Nie przechodzic na
  Firebase Blaze ani na platny plan Render.


------------------------------------------------------------------------------
11. ZNANE OGRANICZENIA I ROZWIAZYWANIE PROBLEMOW
------------------------------------------------------------------------------

  Znane ograniczenia
  - Rate limit per posrednik: Render przepuszcza ruch przez Cloudflare i
    wlasny load balancer (2 posredniki), a aplikacja ufa jednemu
    (app.set('trust proxy', 1)). Limit 2000/15 min liczy sie wiec dla adresu
    Cloudflare, nie uzytkownika. Do poprawy: konfigurowalna liczba
    zaufanych posrednikow (na Render: 2).
  - Pierwsze wejscie po 15 min bezczynnosci trwa do ok. minuty (wybudzanie).
  - E-maile sa symulowane (EMAIL_MODE=simulation).

  Objaw -> przyczyna / rozwiazanie
  - /readyz = not_ready, w logach "The file at /etc/secrets/firebase-sa.json
    does not exist"  -> brak Secret File na Render (pkt 4), potem Manual Deploy.
  - Logowanie: auth/unauthorized-domain -> dodac domene onrender.com w
    Firebase -> Authentication -> Authorized domains.
  - Blad o brakujacym indeksie Firestore -> wgrac indeksy (pkt 5.A.6) i
    poczekac, az zbuduja sie (Firestore -> Indexes).
  - firebase deploy: "this index is not necessary" -> indeks jednopolowy w
    firestore.indexes.json (Firestore tworzy go sam) - usunac wpis.
  - Nagle bledy bazy w ciagu dnia -> wyczerpany dzienny limit Spark; wraca
    sam po resecie (ok. 09:00 czasu polskiego).
  - build-push.ps1: "repository name must be lowercase" / "Nieprawidlowy
    -DockerHubUser" -> podac prawdziwy login Docker Hub, nie przyklad.
  - Logi aplikacji: Render -> Logs; szukac "request failed" (pole "err"
    zawiera przyczyne).


------------------------------------------------------------------------------
12. ALTERNATYWNE WDROZENIA
------------------------------------------------------------------------------

  W repo sa tez gotowe instrukcje dla innych platform (nieuzywane obecnie):
  - deploy/gcp   - Google Cloud Run + Firebase (wymaga Free Trial z karta),
                   z budzetem i funkcja odcinajaca rozliczenia przy limicie.
  - deploy/azure - Azure for Students (bez karty) + Firebase Spark,
                   Azure Container Apps + Azure Container Registry.
