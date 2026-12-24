# Writes files.json in each folder under data\ (the list of files the page may read there).
# GitHub Pages cannot list a folder, so the page reads this list instead.
# The public sample data lives here (data\<name>\); DrawMapPhone2 reads it from this site too,
# so after a change here also run DrawMapPhone2\tools\make-manifest.ps1.
# Shape files and the road network also get their hash (the first 16 characters of the SHA-256), by which js\worker.js and
# js\routeworker.js know whether the copy kept in the browser is current.
# Run it after adding, removing or replacing files in data\.
param([string]$Root = (Join-Path $PSScriptRoot '..\data'))

Get-ChildItem -LiteralPath $Root -Directory | ForEach-Object {
    $dir = $_
    $items = New-Object System.Collections.ArrayList
    foreach ($f in Get-ChildItem -LiteralPath $dir.FullName -File | Where-Object { $_.Name -ne 'files.json' } | Sort-Object Name) {
        $item = [ordered]@{ name = $f.Name; kind = 'file'; size = $f.Length }
        if ($f.Extension -in '.shp', '.rgraph') { $item.hash = (Get-FileHash -LiteralPath $f.FullName -Algorithm SHA256).Hash.Substring(0, 16).ToLowerInvariant() }
        [void]$items.Add($item)
    }
    $json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Depth 3 }
    [IO.File]::WriteAllText((Join-Path $dir.FullName 'files.json'), $json, (New-Object Text.UTF8Encoding $false))
    "{0}: {1} files" -f $dir.Name, $items.Count
}
