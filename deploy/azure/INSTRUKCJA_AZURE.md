# TicketMaestro na Azure for Students (bez karty płatniczej)

## Jak to będzie zbudowane

```
Przeglądarka ──► Azure Container Apps (React + Express, 1 kontener, 0–1 replik)
                    ├─► Firebase Authentication  ┐  plan Spark: darmowy, bez karty,
                    └─► Cloud Firestore          ┘  po przekroczeniu limitu usługa staje, nie nalicza opłat
Obraz aplikacji: Azure Container Registry (budowany lokalnie Dockerem)
```

- **Azure for Students** daje 100 USD kredytu na 12 miesięcy, bez karty. Po wyczerpaniu kredytu subskrypcja jest wyłączana, a **nie** obciążana.
- **Firebase Spark** to darmowy plan Firebase, bez karty. Azure nie ma Firebase, więc logowanie i baza zostają u Google, ale za darmo.
- **Obraz budujesz lokalnie**, bo ACR Tasks (`az acr build`) nie działa na subskrypcjach studenckich. Docker Desktop masz już zainstalowany.

Pliki w tym folderze:

| Plik | Do czego |
| --- | --- |
| `deploy.ps1` | Buduje obraz, wypycha do rejestru i wdraża/aktualizuje aplikację jednym poleceniem |

Komendy uruchamiaj w PowerShell z głównego folderu repozytorium `ticket-maestro`.

---

## Koszty (wszystko z kredytu, karta nie jest podpięta)

| Usługa | Koszt |
| --- | --- |
| Azure Container Apps | Mieści się w darmowym limicie: 180 000 vCPU-s, 360 000 GiB-s i 2 mln zapytań miesięcznie. Przy braku ruchu aplikacja schodzi do 0 replik. |
| Azure Container Registry Basic | **ok. 5 USD/mies.** To główny koszt, ok. 60 USD z kredytu przez 12 miesięcy. |
| Logi | 0, środowisko jest tworzone bez Log Analytics (`--logs-destination none`). |
| Firebase Spark | 0, twarde limity: 50 tys. odczytów i 20 tys. zapisów dziennie. |

Zasady:
- **Nigdy nie klikaj „Upgrade” / „Przejdź na płatność zgodnie z rzeczywistym użyciem”** i nie dodawaj karty w Azure ani w Firebase.
- Stan kredytu sprawdzisz na https://www.microsoftazuresponsorships.com/Balance.
- Po zakończeniu projektu usuń wszystko jedną komendą: `az group delete --name ticket-maestro-rg`.

---

## 0. Przygotowanie komputera

```powershell
winget install --exact --id Microsoft.AzureCLI
```

Zamknij i otwórz PowerShell ponownie, uruchom Docker Desktop i sprawdź:

```powershell
az version
docker info
```

---

## 1. Aktywacja Azure for Students

1. Wejdź na https://azure.microsoft.com/free/students i zarejestruj się **uczelnianym adresem e-mail**. Karta nie jest potrzebna.
2. Sprawdź, w jakich regionach wolno Ci tworzyć zasoby. Subskrypcje studenckie mają ograniczoną listę regionów, inną dla różnych osób:
   - portal.azure.com → **Policy → Assignments → „Allowed resource deployment regions”** → zakładka **Parameters**.
   - Wybierz region z tej listy, najlepiej europejski: `polandcentral`, `swedencentral`, `germanywestcentral`, `northeurope` lub `westeurope`.

---

## 2. Firebase w planie Spark (logowanie + baza)

Utwórz **nowy** projekt Firebase. Nie używaj projektu z Google Cloud, który ma podpięte rozliczenia.

1. https://console.firebase.google.com → **Create a project** → nazwa np. `ticket-maestro-pp`. Analytics możesz wyłączyć. Projekt startuje w planie **Spark**: nie podawaj karty i nie klikaj „Upgrade to Blaze”.
2. **Build → Authentication → Get started → Sign-in method → Email/Password → Enable.**
3. **Build → Firestore Database → Create database** → wybierz `Standard` (jeśli konsola pyta o edycję) → lokalizacja `europe-central2` (Warszawa) → tryb **Production**.
4. **Project settings → General → Your apps → `</>` (Web)** → zarejestruj aplikację i zanotuj:
   - `projectId` (np. `ticket-maestro-pp`),
   - `apiKey` (zaczyna się od `AIza...`, jest publiczny).
5. **Project settings → Service accounts → Generate new private key.** Zapisz plik jako
   `$HOME\ticket-maestro-secrets\firebase-sa.json`.
   - To **sekret**: daje pełny dostęp do bazy. Nie wrzucaj go do repozytorium, maila ani czatu.
   - Skrypt odmówi pracy, jeśli klucz będzie leżał w folderze `ticket-maestro`, bo trafiłby wtedy do obrazu Dockera.
6. Wgraj reguły (deny-all) i indeksy Firestore:
   ```powershell
   npx firebase-tools@15 login
   npx firebase-tools@15 deploy --only "firestore:rules,firestore:indexes" --project ticket-maestro-pp
   ```

---

## 3. Zasoby w Azure (jednorazowo)

```powershell
az login
az extension add --name containerapp --upgrade
az provider register --namespace Microsoft.App --wait
az provider register --namespace Microsoft.ContainerRegistry --wait
az provider register --namespace Microsoft.OperationalInsights --wait

$RG  = "ticket-maestro-rg"
$LOC = "polandcentral"                       # region z listy dozwolonych (krok 1)
$ACR = "ticketmaestro$(Get-Random -Maximum 99999)"   # globalnie unikalna nazwa, same małe litery i cyfry
$ACR                                         # zapisz tę nazwę, przyda się przy kolejnych wdrożeniach

az group create --name $RG --location $LOC
az acr create --name $ACR --resource-group $RG --location $LOC --sku Basic --admin-enabled true
az containerapp env create --name ticket-maestro-env --resource-group $RG --location $LOC --logs-destination none
```

Jeśli pojawi się `RequestDisallowedByAzure`, wybrany region nie jest dozwolony. Usuń grupę (`az group delete --name $RG`) i powtórz z innym regionem z listy.

---

## 4. Wdrożenie (to samo polecenie przy każdej nowej wersji)

```powershell
.\deploy\azure\deploy.ps1 -ResourceGroup $RG -Location $LOC -AcrName $ACR -FirebaseProjectId "ticket-maestro-pp" -FirebaseApiKey "AIza..." -ServiceAccountKey "$HOME\ticket-maestro-secrets\firebase-sa.json"
```

Jeśli PowerShell zablokuje skrypt („running scripts is disabled”), uruchom go tak:

```powershell
powershell -ExecutionPolicy Bypass -File .\deploy\azure\deploy.ps1 -ResourceGroup ticket-maestro-rg -Location polandcentral -AcrName TWOJA_NAZWA_ACR -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey AIza... -ServiceAccountKey $HOME\ticket-maestro-secrets\firebase-sa.json
```

Co robi skrypt:
1. Sprawdza, czy klucz jest poprawny i należy do podanego projektu Firebase.
2. Buduje obraz lokalnie z produkcyjną konfiguracją Firebase (bez emulatora) i wypycha go do ACR.
3. Tworzy aplikację w Container Apps (0–1 replik, 0,5 vCPU / 1 GiB, do 10 równoległych zapytań na replikę). Klucz Firebase przekazuje jako sekret zamontowany w pliku `/mnt/secrets/firebase-sa.json`.
4. Ustawia `WEB_ORIGIN` na adres aplikacji i wypisuje go na końcu.

Pierwszy build trwa kilka minut. Kolejne są szybsze dzięki cache Dockera.

---

## 5. Po pierwszym wdrożeniu

1. **Firebase Console → Authentication → Settings → Authorized domains → Add domain**: wpisz domenę wypisaną przez skrypt, np. `ticket-maestro.xyz.polandcentral.azurecontainerapps.io` (bez `https://`). Bez tego logowanie nie zadziała.
2. Otwórz `https://<adres>/readyz`. Powinno zwrócić `{"status":"ready"}`. Pierwsze wejście po przerwie trwa kilka–kilkanaście sekund, bo aplikacja „budzi się” z 0 replik.
3. **Pierwszy administrator:** zarejestruj się w aplikacji. Potem w Firebase Console → Firestore → kolekcja `users` → Twój dokument zmień pole `role` z `USER` na `ADMIN`. Wyloguj się i zaloguj ponownie.
4. W chmurze nie ma danych demo (seed działa tylko na emulatorach). Wydarzenia tworzysz z UI jako MANAGER/ADMIN.

Jeśli coś nie działa, logi na żywo zobaczysz tak:

```powershell
az containerapp logs show --name ticket-maestro --resource-group $RG --follow
```

---

## 6. Testy obciążeniowe

- **Pełne testy (k6, JMeter, oversale 500 VU) uruchamiaj lokalnie** (`pnpm dev` albo `docker compose up`). Są darmowe i nic nie trafia do chmury.
- W chmurze **tylko krótki test dymny**. Firebase Spark ma 50 tys. odczytów dziennie, a jedna iteracja testu `load` zużywa ok. 28 odczytów. Kilka minut większego testu zablokowałoby bazę do następnego dnia (bez kosztów, ale aplikacja przestałaby działać). Bezpieczny przykład (ok. 10–15 tys. odczytów, czyli mniej niż 1/3 dziennego limitu):
  ```powershell
  $env:BASE_URL = "https://<adres-aplikacji>"
  $env:ALLOW_REMOTE_LOAD_TESTS = "true"
  $env:START_VUS = "5"; $env:TARGET_VUS = "5"; $env:HOLD_DURATION = "1m"; $env:SUMMARY_NAME = "azure-smoke"
  k6 run tests/performance/k6/load.js
  ```
- Zużycie Firestore sprawdzisz w Firebase Console → Firestore → **Usage**.

---

## 7. Sprzątanie

```powershell
az group delete --name ticket-maestro-rg --yes
```

Usuwa aplikację, rejestr i środowisko, więc kredyt przestaje schodzić. Projekt Firebase w planie Spark możesz zostawić, bo nic nie kosztuje.
