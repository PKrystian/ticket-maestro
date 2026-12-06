<#
.SYNOPSIS
  Buduje obraz TicketMaestro lokalnym Dockerem, wypycha go do Azure Container Registry
  i wdraża (albo aktualizuje) aplikację w Azure Container Apps.

.DESCRIPTION
  Klucz konta serwisowego Firebase trafia do aplikacji jako sekret Container Apps zamontowany
  jako plik /mnt/secrets/firebase-sa.json. Nie jest wbudowywany w obraz ani zapisywany w repozytorium.
  Tymczasowy plik YAML z sekretami jest usuwany zaraz po wdrożeniu.

.EXAMPLE
  .\deploy\azure\deploy.ps1 -ResourceGroup ticket-maestro-rg -Location polandcentral `
    -AcrName ticketmaestro12345 -FirebaseProjectId ticket-maestro-abc `
    -FirebaseApiKey AIza... -ServiceAccountKey $HOME\ticket-maestro-secrets\firebase-sa.json

.EXAMPLE
  # Ponowne wdrożenie istniejącego obrazu bez budowania:
  .\deploy\azure\deploy.ps1 ... -SkipBuild -Tag 20261206-153000
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$ResourceGroup,
  [Parameter(Mandatory = $true)][string]$Location,
  [Parameter(Mandatory = $true)][string]$AcrName,
  [Parameter(Mandatory = $true)][string]$FirebaseProjectId,
  [Parameter(Mandatory = $true)][string]$FirebaseApiKey,
  [Parameter(Mandatory = $true)][string]$ServiceAccountKey,
  [string]$FirebaseAuthDomain = '',
  [string]$AppName = 'ticket-maestro',
  [string]$EnvironmentName = 'ticket-maestro-env',
  [string]$SourceDir = '',
  [string]$Tag = (Get-Date -Format 'yyyyMMdd-HHmmss'),
  [switch]$SkipBuild
)

function Invoke-Checked {
  param([string]$File, [string[]]$Arguments)
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Polecenie '$File $($Arguments[0]) $($Arguments[1])' zakończyło się kodem $LASTEXITCODE." }
}

function Get-AzText {
  param([string[]]$Arguments)
  $out = & az @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Polecenie 'az $($Arguments[0]) $($Arguments[1])' nie powiodło się." }
  return ($out | Out-String).Trim()
}

function ConvertTo-YamlSingleQuoted {
  param([string]$Value)
  return "'" + $Value.Replace("'", "''") + "'"
}

# --- Walidacja wejścia -------------------------------------------------------
if ($SkipBuild -and -not $PSBoundParameters.ContainsKey('Tag')) {
  throw 'Przy -SkipBuild podaj -Tag istniejącego obrazu.'
}
if (-not $FirebaseAuthDomain) { $FirebaseAuthDomain = "$FirebaseProjectId.firebaseapp.com" }
# $PSScriptRoot bywa pusty w domyślnych wartościach parametrów (Windows PowerShell 5.1 + -File), więc liczymy tutaj.
if (-not $SourceDir) { $SourceDir = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '..\..' }

$source =(Resolve-Path $SourceDir -ErrorAction Stop).Path
$keyPath = (Resolve-Path $ServiceAccountKey -ErrorAction Stop).Path
if ($keyPath.StartsWith($source, [StringComparison]::OrdinalIgnoreCase)) {
  throw "Klucz $keyPath leży w folderze projektu i trafiłby do obrazu Dockera. Przenieś go poza $source."
}
$keyRaw = [System.IO.File]::ReadAllText($keyPath)
$key = $keyRaw | ConvertFrom-Json -ErrorAction Stop
if ($key.type -ne 'service_account') { throw 'Podany plik nie jest kluczem konta serwisowego (pole type != service_account).' }
if ($key.project_id -ne $FirebaseProjectId) { throw "Klucz należy do projektu '$($key.project_id)', a podano -FirebaseProjectId '$FirebaseProjectId'." }

$registry = "$AcrName.azurecr.io"
$image = "$registry/ticket-maestro:$Tag"

# --- Budowa i wypchnięcie obrazu --------------------------------------------
if (-not $SkipBuild) {
  Write-Host "==> Logowanie do rejestru $registry"
  Invoke-Checked az @('acr', 'login', '--name', $AcrName)

  Write-Host "==> Budowa obrazu $image"
  Invoke-Checked docker @('build', '--tag', $image,
    '--build-arg', "VITE_FIREBASE_API_KEY=$FirebaseApiKey",
    '--build-arg', "VITE_FIREBASE_AUTH_DOMAIN=$FirebaseAuthDomain",
    '--build-arg', "VITE_FIREBASE_PROJECT_ID=$FirebaseProjectId",
    '--build-arg', 'VITE_FIREBASE_AUTH_EMULATOR_URL=',
    $source)

  Write-Host "==> Wypychanie obrazu"
  Invoke-Checked docker @('push', $image)
}

# --- Dane potrzebne do wdrożenia --------------------------------------------
Write-Host '==> Pobieranie danych środowiska i rejestru'
$envId = Get-AzText @('containerapp', 'env', 'show', '--name', $EnvironmentName, '--resource-group', $ResourceGroup, '--query', 'id', '--output', 'tsv')
$acrUser = Get-AzText @('acr', 'credential', 'show', '--name', $AcrName, '--query', 'username', '--output', 'tsv')
$acrPassword = Get-AzText @('acr', 'credential', 'show', '--name', $AcrName, '--query', 'passwords[0].value', '--output', 'tsv')
$existingFqdn = (Get-AzText @('containerapp', 'list', '--resource-group', $ResourceGroup, '--query', "[?name=='$AppName'].properties.configuration.ingress.fqdn", '--output', 'tsv')).Split("`n")[0].Trim()
$script:appExists = [bool]$existingFqdn

$keyIndented = ($keyRaw.Trim() -split "`r?`n" | ForEach-Object { '          ' + $_ }) -join "`n"

function Publish-TicketMaestro {
  param([string]$Origin)

  $yaml = @"
location: $(ConvertTo-YamlSingleQuoted $Location)
type: Microsoft.App/containerApps
properties:
  managedEnvironmentId: $(ConvertTo-YamlSingleQuoted $envId)
  configuration:
    activeRevisionsMode: Single
    ingress:
      external: true
      targetPort: 8080
      transport: auto
      allowInsecure: false
    registries:
      - server: $(ConvertTo-YamlSingleQuoted $registry)
        username: $(ConvertTo-YamlSingleQuoted $acrUser)
        passwordSecretRef: acr-password
    secrets:
      - name: acr-password
        value: $(ConvertTo-YamlSingleQuoted $acrPassword)
      - name: firebase-sa
        value: |
$keyIndented
  template:
    containers:
      - name: ticket-maestro
        image: $(ConvertTo-YamlSingleQuoted $image)
        resources:
          cpu: 0.5
          memory: 1Gi
        env:
          - name: NODE_ENV
            value: 'production'
          - name: PORT
            value: '8080'
          - name: FIREBASE_PROJECT_ID
            value: $(ConvertTo-YamlSingleQuoted $FirebaseProjectId)
          - name: WEB_ORIGIN
            value: $(ConvertTo-YamlSingleQuoted $Origin)
          - name: EMAIL_MODE
            value: 'simulation'
          - name: GOOGLE_APPLICATION_CREDENTIALS
            value: '/mnt/secrets/firebase-sa.json'
        volumeMounts:
          - volumeName: firebase-secrets
            mountPath: /mnt/secrets
    scale:
      minReplicas: 0
      maxReplicas: 1
      rules:
        - name: http-concurrency
          http:
            metadata:
              concurrentRequests: '10'
    volumes:
      - name: firebase-secrets
        storageType: Secret
        secrets:
          - secretRef: firebase-sa
            path: firebase-sa.json
"@

  $tmp = Join-Path ([System.IO.Path]::GetTempPath()) ('ticket-maestro-' + [guid]::NewGuid().ToString('N') + '.yaml')
  try {
    [System.IO.File]::WriteAllText($tmp, $yaml, (New-Object System.Text.UTF8Encoding($false)))
    $verb = if ($script:appExists) { 'update' } else { 'create' }
    Write-Host "==> az containerapp $verb ($AppName, WEB_ORIGIN=$Origin)"
    Invoke-Checked az @('containerapp', $verb, '--name', $AppName, '--resource-group', $ResourceGroup, '--yaml', $tmp, '--output', 'none')
    $script:appExists = $true
  }
  finally {
    Remove-Item -LiteralPath $tmp -Force -ErrorAction SilentlyContinue
  }
}

# --- Wdrożenie ---------------------------------------------------------------
if ($existingFqdn) {
  Publish-TicketMaestro -Origin "https://$existingFqdn"
}
else {
  # Pierwsze wdrożenie: adres aplikacji poznajemy dopiero po utworzeniu, więc WEB_ORIGIN ustawiamy w drugim przebiegu.
  Publish-TicketMaestro -Origin 'http://localhost'
  $existingFqdn = Get-AzText @('containerapp', 'show', '--name', $AppName, '--resource-group', $ResourceGroup, '--query', 'properties.configuration.ingress.fqdn', '--output', 'tsv')
  Publish-TicketMaestro -Origin "https://$existingFqdn"
}

Write-Host ''
Write-Host "Gotowe. Aplikacja:  https://$existingFqdn"
Write-Host "Sprawdzenie:        https://$existingFqdn/readyz"
Write-Host "Domena do Firebase Auth (Authorized domains): $existingFqdn"
