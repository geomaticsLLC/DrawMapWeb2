<#
  Raise the version number in every script and style address (?v=N) before publishing, so
  browsers load the new files at once instead of reusing ones they downloaded before.

      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1          (adds 1)
      powershell -ExecutionPolicy Bypass -File tools\set-version.ps1 -Version 7
#>
param([int]$Version = 0)
$root = Split-Path -Parent $PSScriptRoot
$files = @(Join-Path $root 'index.html') + @(Get-ChildItem (Join-Path $root 'js') -Filter *.js | ForEach-Object { $_.FullName })
if ($Version -le 0) {
    $current = 0
    foreach ($f in $files) {
        foreach ($m in [regex]::Matches([IO.File]::ReadAllText($f), '\?v=(\d+)')) { $current = [Math]::Max($current, [int]$m.Groups[1].Value) }
    }
    $Version = $current + 1
}
foreach ($f in $files) {
    $text = [IO.File]::ReadAllText($f)
    $new = [regex]::Replace($text, '(\.(js|css))\?v=\d+', "`$1?v=$Version")
    if ($new -ne $text) { [IO.File]::WriteAllText($f, $new) }
}
Write-Host "Version set to $Version"
