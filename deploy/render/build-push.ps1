<#
.SYNOPSIS
  Buduje obraz TicketMaestro z produkcyjną konfiguracją Firebase, wypycha go do Docker Hub
  i (opcjonalnie) uruchamia wdrożenie na Render przez Deploy Hook.

.DESCRIPTION
  Obraz jest publiczny, ale nie zawiera sekretów: Firebase apiKey i projectId to publiczna
  konfiguracja przeglądarki. Klucz konta serwisowego trafia do Render osobno, jako Secret File.
  Skrypt przerywa pracę, jeśli w folderze projektu leży jakikolwiek plik z kluczem prywatnym.

.EXAMPLE
  .\deploy\render\build-push.ps1 -DockerHubUser jankowalski -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey AIza...

.EXAMPLE
  .\deploy\render\build-push.ps1 -DockerHubUser jankowalski -FirebaseProjectId ticket-maestro-pp -FirebaseApiKey AIza... `
    -DeployHookUrl "https://api.render.com/deploy/srv-xxxx?key=yyyy"
#>
[CmdletBinding()]
param(
  [Parameter(Mandatory = $true)][string]$DockerHubUser,
  [Parameter(Mandatory = $true)][string]$FirebaseProjectId,
  [Parameter(Mandatory = $true)][string]$FirebaseApiKey,
  [string]$FirebaseAuthDomain = '',
  [string]$ImageName = 'ticket-maestro',
  [string]$SourceDir = '',
  [string]$Tag = (Get-Date -Format 'yyyyMMdd-HHmmss'),
  [string]$DeployHookUrl = ''
)

function Invoke-Checked {
  param([string]$File, [string[]]$Arguments)
  & $File @Arguments
  if ($LASTEXITCODE -ne 0) { throw "Polecenie '$File $($Arguments[0])' zakończyło się kodem $LASTEXITCODE." }
}

if ($DockerHubUser -cnotmatch '^[a-z0-9]{4,30}$') {
  throw "Nieprawidłowy -DockerHubUser '$DockerHubUser'. Podaj swój login Docker Hub (4-30 małych liter/cyfr), a nie przykład z instrukcji."
}
if ($FirebaseProjectId -match 'x{3,}') {
  throw "Nieprawidłowy -FirebaseProjectId '$FirebaseProjectId'. Podaj prawdziwe Project ID z ustawień Firebase."
}
if (-not $FirebaseAuthDomain) { $FirebaseAuthDomain = "$FirebaseProjectId.firebaseapp.com" }
# $PSScriptRoot bywa pusty w domyślnych wartościach parametrów (Windows PowerShell 5.1 + -File), więc liczymy tutaj.
if (-not $SourceDir) { $SourceDir = Join-Path (Split-Path -Parent $MyInvocation.MyCommand.Path) '..\..' }
$source =(Resolve-Path $SourceDir -ErrorAction Stop).Path

# Obraz będzie publiczny: upewnij się, że do kontekstu builda nie trafi żaden klucz prywatny.
$leaked = Get-ChildItem -Path $source -Recurse -File -Include '*.json', '*.pem', '*.key' -ErrorAction SilentlyContinue |
  Where-Object { $_.FullName -notmatch '[\\/](node_modules|\.git)[\\/]' -and $_.Length -lt 1MB } |
  Where-Object { Select-String -LiteralPath $_.FullName -Pattern 'BEGIN PRIVATE KEY' -SimpleMatch -Quiet }
if ($leaked) {
  throw "W folderze projektu są pliki z kluczem prywatnym (trafiłyby do publicznego obrazu): $($leaked.FullName -join ', ')"
}

$repo = "docker.io/$DockerHubUser/$ImageName"
$image = "${repo}:$Tag"

Write-Host "==> Budowa obrazu $image"
Invoke-Checked docker @('build', '--tag', $image, '--tag', "${repo}:latest",
  '--build-arg', "VITE_FIREBASE_API_KEY=$FirebaseApiKey",
  '--build-arg', "VITE_FIREBASE_AUTH_DOMAIN=$FirebaseAuthDomain",
  '--build-arg', "VITE_FIREBASE_PROJECT_ID=$FirebaseProjectId",
  '--build-arg', 'VITE_FIREBASE_AUTH_EMULATOR_URL=',
  $source)

Write-Host '==> Wypychanie do Docker Hub (wymaga wcześniejszego: docker login)'
Invoke-Checked docker @('push', $image)
Invoke-Checked docker @('push', "${repo}:latest")

if ($DeployHookUrl) {
  $separator = if ($DeployHookUrl.Contains('?')) { '&' } else { '?' }
  $hook = $DeployHookUrl + $separator + 'imgURL=' + [uri]::EscapeDataString($image)
  Write-Host '==> Uruchamianie wdrożenia na Render (Deploy Hook)'
  $null = Invoke-RestMethod -Method Post -Uri $hook
  Write-Host 'Wdrożenie zlecone. Postęp zobaczysz w panelu Render → Events.'
}
else {
  Write-Host ''
  Write-Host "Obraz gotowy: $image"
  Write-Host 'W panelu Render: Manual Deploy → Deploy latest reference (albo podaj -DeployHookUrl).'
}
