<#
  Local test server for DrawMap Web (only for testing on this computer; Windows PowerShell 5.1+).

      powershell -ExecutionPolicy Bypass -File tools\devserver.ps1 -Port 8765 [-Data "C:\folder1;C:\folder2"]

  Serves the web app from its own folder at http://localhost:<port>/ and, for the test mode
  (http://localhost:<port>/?testdata), the -Data folders at /testdata/ (merged; the first folder
  that has a file wins).  /testdata/<subfolder>/?list returns the file names as JSON.  Range
  requests are supported, so large files are read in pieces.  Listens on localhost only.
#>
param(
    [int]$Port = 8765,
    [string]$Data = '',
    [string]$SampleData = (Join-Path (Split-Path -Parent (Split-Path -Parent $PSScriptRoot)) 'DrawMapWeb2\data')
)
$ErrorActionPreference = 'Stop'
$webRoot = Split-Path -Parent $PSScriptRoot
$dataRoots = @($Data.Split(';') | Where-Object { $_.Trim().Length -gt 0 } | ForEach-Object { [IO.Path]::GetFullPath($_.Trim()) })
$types = @{ '.js' = 'text/javascript'; '.css' = 'text/css'; '.html' = 'text/html; charset=utf-8'; '.json' = 'application/json'
            '.svg' = 'image/svg+xml'; '.png' = 'image/png'; '.md' = 'text/plain; charset=utf-8' }

function Send-Bytes($resp, [byte[]]$bytes, [string]$type, [int]$status = 200) {
    $resp.StatusCode = $status
    $resp.ContentType = $type
    $resp.ContentLength64 = $bytes.Length
    $resp.OutputStream.Write($bytes, 0, $bytes.Length)
}

function Send-File($req, $resp, [string]$full, [string]$type) {
    $fs = [IO.File]::OpenRead($full)
    try {
        $size = $fs.Length
        $start = [int64]0; $end = $size - 1
        $range = $req.Headers['Range']
        if ($range -and $range -match '^bytes=(\d+)-(\d*)$') {
            $start = [int64]$Matches[1]
            if ($Matches[2].Length -gt 0) { $end = [Math]::Min([int64]$Matches[2], $size - 1) }
            if ($start -gt $end) {
                $resp.StatusCode = 416
                $resp.AddHeader('Content-Range', "bytes */$size")
                return
            }
            $resp.StatusCode = 206
            $resp.AddHeader('Content-Range', "bytes $start-$end/$size")
        } else {
            $resp.StatusCode = 200
        }
        $resp.ContentType = $type
        $resp.AddHeader('Accept-Ranges', 'bytes')
        $resp.ContentLength64 = $end - $start + 1
        if ($req.HttpMethod -eq 'HEAD') { return }
        [void]$fs.Seek($start, 'Begin')
        $buffer = New-Object byte[] (1MB)
        $remaining = $end - $start + 1
        while ($remaining -gt 0) {
            $n = $fs.Read($buffer, 0, [int][Math]::Min($buffer.Length, $remaining))
            if ($n -le 0) { break }
            $resp.OutputStream.Write($buffer, 0, $n)
            $remaining -= $n
        }
    } finally {
        $fs.Dispose()
    }
}

function Get-Listing([string]$rel) {
    $seen = @{}
    $list = New-Object System.Collections.ArrayList
    foreach ($root in $dataRoots) {
        $folder = if ($rel) { Join-Path $root $rel } else { $root }
        if (-not (Test-Path -LiteralPath $folder -PathType Container)) { continue }
        foreach ($item in Get-ChildItem -LiteralPath $folder -Force -ErrorAction SilentlyContinue) {
            if ($seen.ContainsKey($item.Name.ToLowerInvariant())) { continue }
            $seen[$item.Name.ToLowerInvariant()] = $true
            if ($item.PSIsContainer) { [void]$list.Add([ordered]@{ name = $item.Name; kind = 'directory' }) }
            else { [void]$list.Add([ordered]@{ name = $item.Name; kind = 'file'; size = $item.Length }) }
        }
    }
    if ($list.Count -eq 0) { return '[]' }
    return (ConvertTo-Json -InputObject @($list) -Compress -Depth 3)
}

$listener = New-Object System.Net.HttpListener
$listener.Prefixes.Add("http://localhost:$Port/")
$listener.Start()
Write-Host "DrawMap Web test server: http://localhost:$Port/"

while ($listener.IsListening) {
    $ctx = $listener.GetContext()
    $req = $ctx.Request; $resp = $ctx.Response
    try {
        $resp.AddHeader('Cache-Control', 'no-store')
        $path = [Uri]::UnescapeDataString($req.Url.AbsolutePath)
        if ($path.Split('/') -contains '..') { $resp.StatusCode = 403 }
        elseif ($path.StartsWith('/DrawMapWeb2/data/')) {
            # The sample data, as on GitHub Pages where it is read from the DrawMapWeb2 site.
            $full = Join-Path $SampleData ($path.Substring('/DrawMapWeb2/data/'.Length).Replace('/', '\'))
            if (Test-Path -LiteralPath $full -PathType Leaf) {
                $type = if ($full.EndsWith('.json')) { 'application/json' } else { 'application/octet-stream' }
                Send-File $req $resp $full $type
            } else { $resp.StatusCode = 404 }
        }
        elseif ($path.StartsWith('/testdata/')) {
            $rel = $path.Substring('/testdata/'.Length).Trim('/').Replace('/', '\')
            if ($req.Url.Query -eq '?list') {
                Send-Bytes $resp ([Text.Encoding]::UTF8.GetBytes((Get-Listing $rel))) 'application/json'
            } else {
                $found = $null
                foreach ($root in $dataRoots) {
                    $full = Join-Path $root $rel
                    if (Test-Path -LiteralPath $full -PathType Leaf) { $found = $full; break }
                }
                if ($found) { Send-File $req $resp $found 'application/octet-stream' } else { $resp.StatusCode = 404 }
            }
        } else {
            if ($path -eq '/') { $path = '/index.html' }
            $full = Join-Path $webRoot ($path.TrimStart('/').Replace('/', '\'))
            if (Test-Path -LiteralPath $full -PathType Leaf) {
                $ext = [IO.Path]::GetExtension($full).ToLowerInvariant()
                $type = if ($types.ContainsKey($ext)) { $types[$ext] } else { 'application/octet-stream' }
                Send-File $req $resp $full $type
            } else {
                $resp.StatusCode = 404
            }
        }
    } catch {
        try { $resp.StatusCode = 500 } catch { }
    } finally {
        try { $resp.Close() } catch { }
    }
}
