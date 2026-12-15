# Make the guide PDFs from staff.html / admin.html (headless Chrome).
# Needs the test server on port 8840 (launch config "dakoku-test": python test/serve.py 8840).
# Usage:  powershell -ExecutionPolicy Bypass -File build_pdf.ps1
$ErrorActionPreference = 'Stop'
$here = $PSScriptRoot
$chrome = Join-Path $env:LOCALAPPDATA 'Google\Chrome\Application\chrome.exe'
$tmp = Join-Path $env:TEMP 'dk_guide_pdf'
New-Item -ItemType Directory -Force $tmp | Out-Null

$docs = @(
  @('staff.html', 'staff.pdf', ([string][char]0x4F7F + [char]0x3044 + [char]0x65B9 + [char]0x30AC + [char]0x30A4 + [char]0x30C9 + '_' + [char]0x793E + [char]0x54E1 + [char]0x7528 + '.pdf')),
  @('admin.html', 'admin.pdf', ([string][char]0x4F7F + [char]0x3044 + [char]0x65B9 + [char]0x30AC + [char]0x30A4 + [char]0x30C9 + '_' + [char]0x7BA1 + [char]0x7406 + [char]0x8005 + [char]0x7528 + '.pdf'))
)
$want = $args
foreach ($d in $docs) {
  if ($want.Count -and -not ($want -contains $d[0])) { continue }
  $out = Join-Path $tmp $d[1]
  if (Test-Path $out) { Remove-Item $out }
  $a = @('--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
         "--user-data-dir=$tmp\prof", '--no-pdf-header-footer', '--virtual-time-budget=8000',
         "--print-to-pdf=$out", "http://localhost:8840/guide/$($d[0])")
  Start-Process -FilePath $chrome -ArgumentList $a -Wait -NoNewWindow -RedirectStandardError (Join-Path $tmp 'chrome.log')
  if (-not (Test-Path $out)) { "NG  $($d[0])"; continue }
  Copy-Item $out (Join-Path $here $d[2]) -Force
  "ok  $($d[2])"
}
