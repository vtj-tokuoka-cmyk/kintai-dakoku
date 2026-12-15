# Take the screenshots used in the guides (headless Chrome).
# Needs the test server on port 8840 (launch config "dakoku-test": python test/serve.py 8840).
# Usage:  powershell -ExecutionPolicy Bypass -File shots.ps1 [name ...]
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$chrome = Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'
$tmp = Join-Path $env:TEMP 'dk_shots'
$img = Join-Path $here 'img'
New-Item -ItemType Directory -Force $tmp | Out-Null
New-Item -ItemType Directory -Force $img | Out-Null
$base = 'http://localhost:8840/'
$scale = 2

# page, name, width, height.  Every screen is opened inside frame.html (an iframe of exactly that size) and cropped,
# because headless Chrome resizes the page at capture time and cannot make a window as narrow as a phone.
$shots = @(
  @('index.html', 'login',        375, 812),
  @('index.html', 'pin',          375, 812),
  @('index.html', 'main-before',  375, 812),
  @('index.html', 'main-in',      375, 812),
  @('index.html', 'out-before',   375, 812),
  @('index.html', 'out-confirm',  375, 812),
  @('index.html', 'main-out',     375, 812),
  @('index.html', 'month-btn',    375, 812),
  @('index.html', 'month',        375, 812),
  @('index.html', 'month-tap',    375, 812),
  @('index.html', 'req-form',     375, 812),
  @('index.html', 'month-wait',   375, 812),
  @('admin.html', 'a-login',      940, 400),
  @('admin.html', 'a-month',      940, 380),
  @('admin.html', 'a-detail',     940, 1040),
  @('admin.html', 'a-todo',       1100, 500),
  @('admin.html', 'a-fix',        940, 560),
  @('admin.html', 'a-emp',        940, 470),
  @('admin.html', 'a-emp-edit',   940, 700),
  @('admin.html', 'a-pin-slip',   940, 560),
  @('admin.html', 'a-set',        940, 900)
)
$want = $args
if ($want.Count) { $shots = @($shots | Where-Object { $want -contains $_[1] }) }

foreach ($s in $shots) {
  $page = $s[0]; $name = $s[1]; $w = $s[2]; $h = $s[3]
  $out = Join-Path $tmp ($name + '.png')
  if (Test-Path $out) { Remove-Item $out }
  $url = $base + "guide/frame.html?p=$page&shot=$name&w=$w&h=$h"
  $win = "$([Math]::Max($w + 100, 620)),$($h + 160)"
  $a = @('--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
         "--user-data-dir=$tmp\prof", '--hide-scrollbars', "--force-device-scale-factor=$scale",
         "--window-size=$win", '--virtual-time-budget=5000', "--screenshot=$out", $url)
  Start-Process -FilePath $chrome -ArgumentList $a -Wait -NoNewWindow -RedirectStandardError (Join-Path $tmp 'chrome.log')
  if (-not (Test-Path $out)) { "NG  $name"; continue }
  $dst = Join-Path $img ($name + '.png')
  & python (Join-Path $here 'crop.py') $out $dst ($w * $scale) ($h * $scale)
  "ok  $name"
}
