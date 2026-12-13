# build.ps1 - Build the O-yuan desktop shell (WinForms + WebView2).
# No .NET SDK needed: uses the .NET Framework compiler bundled with Windows,
# plus the WebView2 SDK assemblies (downloaded once, then cached).
# Output: desktop/oyuan-desktop.exe (~40KB, no bundled Chromium).
$ErrorActionPreference = 'Stop'

$here = Split-Path -Parent $MyInvocation.MyCommand.Path
$cache = Join-Path $here '.cache'
$pkgDir = Join-Path $cache 'pkg'
$csc = 'C:\Windows\Microsoft.NET\Framework64\v4.0.30319\csc.exe'

if (-not (Test-Path $csc)) {
  throw "Compiler not found: $csc (requires the built-in .NET Framework 4.x)"
}

# ---- 1. Prepare WebView2 SDK ----
$coreDll = Join-Path $pkgDir 'lib\net462\Microsoft.Web.WebView2.Core.dll'
$winFormsDll = Join-Path $pkgDir 'lib\net462\Microsoft.Web.WebView2.WinForms.dll'
if (-not (Test-Path $coreDll)) {
  New-Item -ItemType Directory -Force -Path $cache | Out-Null
  $zip = Join-Path $cache 'webview2.zip'
  if (-not (Test-Path $zip)) {
    Write-Host 'Downloading WebView2 SDK ...'
    $url = 'https://globalcdn.nuget.org/packages/microsoft.web.webview2.1.0.2903.40.nupkg'
    & node (Join-Path $here 'download-sdk.js') $url $zip
    if ($LASTEXITCODE -ne 0) { throw 'Failed to download WebView2 SDK (check network)' }
  }
  Expand-Archive -Path $zip -DestinationPath $pkgDir -Force
}

if (-not (Test-Path $coreDll)) { throw 'Microsoft.Web.WebView2.Core.dll not found after extraction' }

# ---- 2. Compile ----
$out = Join-Path $here 'oyuan-desktop.exe'
Write-Host 'Compiling desktop shell ...'
$cscArgs = @(
  '/nologo', '/target:winexe', '/optimize+', "/out:$out",
  '/reference:System.dll',
  '/reference:System.Core.dll',
  '/reference:System.Drawing.dll',
  '/reference:System.Windows.Forms.dll',
  "/reference:$coreDll",
  "/reference:$winFormsDll",
  (Join-Path $here 'OyuanDesktop.cs')
)
$icon = Join-Path $here 'oyuan.ico'
if (Test-Path $icon) { $cscArgs = @('/win32icon:' + $icon) + $cscArgs }
$manifest = Join-Path $here 'app.manifest'
if (Test-Path $manifest) { $cscArgs = @('/win32manifest:' + $manifest) + $cscArgs }
& $csc $cscArgs
if ($LASTEXITCODE -ne 0) { throw 'Compilation failed' }

# ---- 3. Copy runtime dependencies next to the exe ----
# These are loaded at runtime (not embedded), so they must sit beside the exe.
$loader = Join-Path $pkgDir 'runtimes\win-x64\native\WebView2Loader.dll'
if (Test-Path $loader) { Copy-Item $loader $here -Force }
foreach ($dll in @($coreDll, $winFormsDll)) {
  if (Test-Path $dll) { Copy-Item $dll $here -Force }
}

Write-Host ('Done: {0} ({1} bytes)' -f $out, (Get-Item $out).Length)
Write-Host 'Run oyuan-desktop.exe directly; it starts the local server and opens a window.'
