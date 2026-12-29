$ErrorActionPreference = 'Stop'
$repoRoot = Split-Path -Parent $PSScriptRoot
$targetDir = Join-Path $env:USERPROFILE '.gemini\config\plugins\user-todos'

Write-Host "Installing Antigravity User Todos plugin to: $targetDir"
if (-not (Test-Path $targetDir)) {
    New-Item -ItemType Directory -Force -Path $targetDir | Out-Null
}

$copyItems = @(
    'plugin.json',
    'mcp_config.json',
    'README.md',
    'LICENSE',
    'THIRD_PARTY_NOTICES.md',
    'assets',
    'server',
    'rules',
    'skills'
)

foreach ($item in $copyItems) {
    $src = Join-Path $repoRoot $item
    $dst = Join-Path $targetDir $item
    if (Test-Path $src) {
        if (Test-Path $dst) { Remove-Item -LiteralPath $dst -Recurse -Force }
        Copy-Item -LiteralPath $src -Destination $dst -Recurse -Force
    }
}

$uiTarget = Join-Path $targetDir 'ui'
New-Item -ItemType Directory -Force -Path $uiTarget | Out-Null
Copy-Item -LiteralPath (Join-Path $repoRoot 'ui\app.html') -Destination (Join-Path $uiTarget 'app.html') -Force

Write-Host "Done! Plugin installed at $targetDir"
Write-Host "Tip: Open Antigravity -> Plugins to confirm '待办 · User Todos' is enabled (restart desktop app if sidebar cache hasn't refreshed)."
