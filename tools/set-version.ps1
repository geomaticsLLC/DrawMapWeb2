<#
  Run before publishing.  It does two things:
    - Raises the version number in every script and style address (?v=N), so browsers load the new
      files at once instead of reusing ones they downloaded before.  Nobody sees this number.
    - Writes the date and hour of publishing, YYYYMMDD:HH in this computer's time (for example
      20261220:08), into js\app.js and index.html.  This is the version the page shows.
      A second version in the same hour gets a decimal point and a number: 20261220:08.1, then .2, .3 ...

      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1          (adds 1)
      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1 -Version 7
      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1 -DateOnly  (only the date and hour; in the same hour nothing changes)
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
# Another version in the same hour as the last one: .1, then .2, ...  (-DateOnly is the same version, so it keeps its number.)
$last = [regex]::Match([IO.File]::ReadAllText((Join-Path $root 'index.html')), '(?<=<meta name="published" content=")(\d{8}:\d\d)(?:\.(\d+))?(?=")')
if ($last.Success -and $last.Groups[1].Value -eq $stamp) {
    $number = if ($last.Groups[2].Success) { [int]$last.Groups[2].Value } else { 0 }
    if (-not $DateOnly) { $number++ }
    if ($number -gt 0) { $stamp += ".$number" }
}
$places = 0
foreach ($f in $files) {
    $text = [IO.File]::ReadAllText($f)
    $new = [regex]::Replace($text, '(\.(js|css))\?v=\d+', "`$1?v=$Version")
    $date = '(?<=const PUBLISHED = '')\d{8}:\d\d(?:\.\d+)?(?='')|(?<=<meta name="published" content=")\d{8}:\d\d(?:\.\d+)?(?=")'
    $places += [regex]::Matches($new, $date).Count
    $new = [regex]::Replace($new, $date, $stamp)
    if ($new -ne $text) { [IO.File]::WriteAllText($f, $new) }
}
if ($places -ne 2) { Write-Error "The publish date was written in $places places instead of 2 (js\app.js and index.html)."; exit 1 }
Write-Host "Version set to $Version, published $stamp"
