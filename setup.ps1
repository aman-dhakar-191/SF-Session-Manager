$ErrorActionPreference = "Stop"

$ProjectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$ExtensionPath = Join-Path $ProjectRoot "extension"
$HostDir = Join-Path $ProjectRoot "native-host"
$HostCmd = Join-Path $HostDir "run-host.cmd"
$HostManifestPath = Join-Path $HostDir "com.sf_session_manager.json"
$ConfigPath = Join-Path $ProjectRoot "config.json"

$Version = (Get-Content -Raw (Join-Path $ExtensionPath "manifest.json") | ConvertFrom-Json).version
Write-Host "`nSF Session Manager v$Version setup" -ForegroundColor Cyan

$NodeCommand = Get-Command node.exe -ErrorAction SilentlyContinue
if (-not $NodeCommand) {
    throw "Node.js was not found. Install the LTS version from https://nodejs.org, close and reopen PowerShell, then run this script again."
}
$Node = $NodeCommand.Source

$ExtensionId = Read-Host "Paste the extension ID from edge://extensions or chrome://extensions"
if ($ExtensionId -notmatch '^[a-p]{32}$') {
    throw "Extension ID format is invalid. Load the unpacked extension first."
}

$ChromeCandidates = @(
    "$env:ProgramFiles\Google\Chrome\Application\chrome.exe",
    "${env:ProgramFiles(x86)}\Google\Chrome\Application\chrome.exe",
    "$env:LOCALAPPDATA\Google\Chrome\Application\chrome.exe"
)
$EdgeCandidates = @(
    "${env:ProgramFiles(x86)}\Microsoft\Edge\Application\msedge.exe",
    "$env:ProgramFiles\Microsoft\Edge\Application\msedge.exe",
    "$env:LOCALAPPDATA\Microsoft\Edge\Application\msedge.exe"
)
$Chrome = $ChromeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1
$Edge = $EdgeCandidates | Where-Object { $_ -and (Test-Path $_) } | Select-Object -First 1

if (-not $Edge -and -not $Chrome) {
    throw "Neither Microsoft Edge nor Google Chrome was found in its usual install folder."
}
if ($Edge -and -not $Chrome) {
    $Choice = "2"
} elseif ($Chrome -and -not $Edge) {
    $Choice = "1"
} else {
    Write-Host "`nWhich browser has the SF Session Manager extension installed?"
    if ($Chrome) { Write-Host "1. Google Chrome" }
    if ($Edge) { Write-Host "2. Microsoft Edge" }
    $Choice = Read-Host "Enter browser number"
}
if ($Choice -eq "1" -and $Chrome) {
    $BrowserPath = $Chrome
    $BrowserName = "Chrome"
} elseif ($Choice -eq "2" -and $Edge) {
    $BrowserPath = $Edge
    $BrowserName = "Edge"
} else {
    throw "Invalid choice or browser executable not found."
}

$ProfilesPath = Join-Path $env:LOCALAPPDATA "SFSessionManager\Profiles"
$LogsPath = Join-Path $env:LOCALAPPDATA "SFSessionManager\logs"
New-Item -ItemType Directory -Force -Path $ProfilesPath, $LogsPath | Out-Null

$config = @{
    chromePath = $BrowserPath
    browserName = $BrowserName
    nodePath = $Node
    extensionPath = $ExtensionPath
    extensionId = $ExtensionId
    profilesPath = $ProfilesPath
    logsPath = $LogsPath
}
$config | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $ConfigPath

$manifest = @{
    name = "com.sf_session_manager"
    description = "SF Session Manager local browser profile launcher"
    path = $HostCmd
    type = "stdio"
    allowed_origins = @("chrome-extension://$ExtensionId/")
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -Encoding UTF8 $HostManifestPath

# Register under both browser registry roots; only the selected browser will invoke it.
$RegistryPaths = @(
    "HKCU:\Software\Google\Chrome\NativeMessagingHosts\com.sf_session_manager",
    "HKCU:\Software\Microsoft\Edge\NativeMessagingHosts\com.sf_session_manager"
)
foreach ($RegistryPath in $RegistryPaths) {
    New-Item -Path $RegistryPath -Force | Out-Null
    Set-Item -Path $RegistryPath -Value $HostManifestPath
}

Write-Host "`nSetup complete." -ForegroundColor Green
Write-Host "Browser: $BrowserName ($BrowserPath)"
Write-Host "Node: $Node"
Write-Host "Extension ID: $ExtensionId"
Write-Host "Native host registered for Chrome and Edge."
Write-Host "Close every $BrowserName window, open it again, then reload your Salesforce tab."
