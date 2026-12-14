# Writes files.json in each folder under data\ (the list of files the page may read there).
# GitHub Pages cannot list a folder, so the page reads this list instead.
# The map data itself is not copied here: every file of the same folder in the DrawMap site
# (DrawMapWeb\data\<name>, published at /DrawMap/data/<name>/) is listed with its url there.
# Files kept here (such as this site's own DrawMap_LinesAndPoints.txt) are listed as they are
# and win over a DrawMap file of the same name.
# Run it after adding, removing or replacing files here or in DrawMapWeb\data.
param(
    [string]$Root = (Join-Path $PSScriptRoot '..\data'),
    [string]$Shared = (Join-Path $PSScriptRoot '..\..\DrawMapWeb\data')
)

Get-ChildItem -LiteralPath $Root -Directory | ForEach-Object {
    $dir = $_
    $seen = @{}
    $items = New-Object System.Collections.ArrayList
    foreach ($f in Get-ChildItem -LiteralPath $dir.FullName -File | Where-Object { $_.Name -ne 'files.json' } | Sort-Object Name) {
        $seen[$f.Name.ToLowerInvariant()] = $true
        [void]$items.Add([ordered]@{ name = $f.Name; kind = 'file'; size = $f.Length })
    }
    $shared = Join-Path $Shared $dir.Name
    $linked = 0
    if (Test-Path -LiteralPath $shared -PathType Container) {
        foreach ($f in Get-ChildItem -LiteralPath $shared -File | Where-Object { $_.Name -ne 'files.json' } | Sort-Object Name) {
            if ($seen.ContainsKey($f.Name.ToLowerInvariant())) { continue }
            $url = '/DrawMap/data/' + [Uri]::EscapeDataString($dir.Name) + '/' + [Uri]::EscapeDataString($f.Name)
            [void]$items.Add([ordered]@{ name = $f.Name; kind = 'file'; size = $f.Length; url = $url })
            $linked++
        }
    }
    $json = if ($items.Count -eq 0) { '[]' } else { ConvertTo-Json -InputObject @($items) -Depth 3 }
    [IO.File]::WriteAllText((Join-Path $dir.FullName 'files.json'), $json, (New-Object Text.UTF8Encoding $false))
    "{0}: {1} files here, {2} read from the DrawMap site" -f $dir.Name, ($items.Count - $linked), $linked
}
