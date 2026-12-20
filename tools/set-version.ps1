<#
  Run before publishing.  It does two things:
    - Raises the version number in every script and style address (?v=N), so browsers load the new
      files at once instead of reusing ones they downloaded before.  Nobody sees this number.
    - Writes the date and hour of publishing, YYYYMMDD:HH in this computer's time (for example
      20261220:08), into js\app.js and index.html.  This is the version the page shows.

      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1          (adds 1)
      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1 -Version 7
      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1 -DateOnly  (only the date and hour)
#>
param([int]$Version = 0, [switch]$DateOnly)
$root = Split-Path -Parent $PSScriptRoot
$files = @(Join-Path $root 'index.html') + @(Get-ChildItem (Join-Path $root 'js') -Filter *.js | ForEach-Object { $_.FullName })
$current = 0
foreach ($f in $files) {
    foreach ($m in [regex]::Matches([IO.File]::ReadAllText($f), '\?v=(\d+)')) { $current = [Math]::Max($current, [int]$m.Groups[1].Value) }
}
if ($DateOnly) { $Version = $current } elseif ($Version -le 0) { $Version = $current + 1 }
$stamp = (Get-Date).ToString('yyyyMMdd:HH', [Globalization.CultureInfo]::InvariantCulture)
$places = 0
foreach ($f in $files) {
    $text = [IO.File]::ReadAllText($f)
    $new = [regex]::Replace($text, '(\.(js|css))\?v=\d+', "`$1?v=$Version")
    $date = '(?<=const PUBLISHED = '')\d{8}:\d\d(?='')|(?<=<meta name="published" content=")\d{8}:\d\d(?=")'
    $places += [regex]::Matches($new, $date).Count
    $new = [regex]::Replace($new, $date, $stamp)
    if ($new -ne $text) { [IO.File]::WriteAllText($f, $new) }
}
if ($places -ne 2) { Write-Error "The publish date was written in $places places instead of 2 (js\app.js and index.html)."; exit 1 }
Write-Host "Version set to $Version, published $stamp"
