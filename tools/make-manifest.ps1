# Writes files.json in each folder under data\ (the list of files the page may read there).
# GitHub Pages cannot list a folder, so the page reads this list instead.
# The public sample data lives here (data\<name>\); DrawMapPhone2 reads it from this site too,
# so after a change here also run DrawMapPhone2\tools\make-manifest.ps1.
# Run it after adding, removing or replacing files in data\.
param([string]$Root = (Join-Path $PSScriptRoot '..\data'))

Get-ChildItem -LiteralPath $Root -Directory | ForEach-Object {
    $dir = $_
    $items = New-Object System.Collections.ArrayList
    foreach ($f in Get-ChildItem -LiteralPath $dir.FullName -File | Where-Object { $_.Name -ne 'files.json' } | Sort-Object Name) {
        [void]$items.Add([ordered]@{ name = $f.Name; kind = 'file'; size = $f.Length })
    }
    $json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Depth 3 }
    [IO.File]::WriteAllText((Join-Path $dir.FullName 'files.json'), $json, (New-Object Text.UTF8Encoding $false))
    "{0}: {1} files" -f $dir.Name, $items.Count
}
