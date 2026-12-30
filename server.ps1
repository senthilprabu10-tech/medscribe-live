# MedScribe Live — Zero-Install Local Web Server (Pure TcpListener, Built-in PowerShell)
param(
  [int]$StartPort = 8765,
  [switch]$NoBrowser
)

$Root = [System.IO.Path]::GetFullPath((Split-Path -Parent $MyInvocation.MyCommand.Path))
$MimeTypes = @{
  ".html" = "text/html; charset=utf-8"
  ".htm"  = "text/html; charset=utf-8"
  ".css"  = "text/css; charset=utf-8"
  ".js"   = "application/javascript; charset=utf-8"
  ".json" = "application/json; charset=utf-8"
  ".svg"  = "image/svg+xml"
  ".png"  = "image/png"
  ".ico"  = "image/x-icon"
  ".txt"  = "text/plain; charset=utf-8"
}

$Listener = $null
$Port = $StartPort
$Loopback = [System.Net.IPAddress]::Loopback

for ($i = 0; $i -lt 15; $i++) {
  $Candidate = $StartPort + $i
  $Try = New-Object System.Net.Sockets.TcpListener($Loopback, $Candidate)
  try {
    $Try.Start()
    $Listener = $Try
    $Port = $Candidate
    break
  } catch {
    try { $Try.Stop() } catch {}
  }
}

if (-not $Listener) {
  Write-Host "Could not open a local port between $StartPort and $($StartPort + 14)." -ForegroundColor Red
  Read-Host "Press Enter to exit"
  exit 1
}

$Url = "http://127.0.0.1:$Port/"
Write-Host ""
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host "   MedScribe Live is running locally!" -ForegroundColor Cyan
Write-Host "   Address: $Url" -ForegroundColor Green
Write-Host "   Keep this window open while using MedScribe Live." -ForegroundColor Gray
Write-Host "   Close this window when you finish for the day." -ForegroundColor Gray
Write-Host "  ======================================================" -ForegroundColor DarkCyan
Write-Host ""

if (-not $NoBrowser) {
  $Chrome = "C:\Program Files\Google\Chrome\Application\chrome.exe"
  $Edge = "C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe"
  if (Test-Path $Chrome) {
    Start-Process $Chrome -ArgumentList $Url
  } elseif (Test-Path $Edge) {
    Start-Process $Edge -ArgumentList $Url
  } else {
    Start-Process $Url
  }
}

function Send-HttpResponse($Stream, [int]$Code, [string]$StatusText, [string]$ContentType, [byte[]]$Body) {
  $Hdr = "HTTP/1.1 $Code $StatusText`r`n" +
         "Content-Type: $ContentType`r`n" +
         "Content-Length: $($Body.Length)`r`n" +
         "Cache-Control: no-cache`r`n" +
         "Connection: close`r`n`r`n"
  $HdrBytes = [System.Text.Encoding]::ASCII.GetBytes($Hdr)
  $Stream.Write($HdrBytes, 0, $HdrBytes.Length)
  if ($Body.Length -gt 0) {
    $Stream.Write($Body, 0, $Body.Length)
  }
  $Stream.Flush()
}

try {
  while ($true) {
    $Client = $Listener.AcceptTcpClient()
    try {
      $Client.ReceiveTimeout = 3000
      $Client.SendTimeout = 5000
      $Stream = $Client.GetStream()
      $Buf = New-Object byte[] 8192
      $Read = $Stream.Read($Buf, 0, $Buf.Length)
      if ($Read -le 0) { $Client.Close(); continue }

      $ReqText = [System.Text.Encoding]::ASCII.GetString($Buf, 0, $Read)
      $FirstLine = ($ReqText -split "`r`n")[0]
      $Parts = $FirstLine -split " "
      if ($Parts.Length -lt 2) { $Client.Close(); continue }

      $RawUrl = ($Parts[1] -split "\?")[0]
      $ReqPath = [System.Uri]::UnescapeDataString($RawUrl)
      if ($ReqPath -eq "/" -or [string]::IsNullOrWhiteSpace($ReqPath)) {
        $ReqPath = "/index.html"
      }

      $SafeRel = $ReqPath.TrimStart("/").Replace("/", [System.IO.Path]::DirectorySeparatorChar)
      $FullPath = [System.IO.Path]::GetFullPath((Join-Path $Root $SafeRel))

      # Prevent path traversal outside app folder
      if (-not $FullPath.StartsWith($Root, [System.StringComparison]::OrdinalIgnoreCase)) {
        $Msg = [System.Text.Encoding]::UTF8.GetBytes("Forbidden")
        Send-HttpResponse $Stream 403 "Forbidden" "text/plain; charset=utf-8" $Msg
      } elseif (Test-Path $FullPath -PathType Leaf) {
        $Ext = [System.IO.Path]::GetExtension($FullPath).ToLowerInvariant()
        $ContentType = if ($MimeTypes.ContainsKey($Ext)) { $MimeTypes[$Ext] } else { "application/octet-stream" }
        $Bytes = [System.IO.File]::ReadAllBytes($FullPath)
        Send-HttpResponse $Stream 200 "OK" $ContentType $Bytes
      } else {
        $Msg = [System.Text.Encoding]::UTF8.GetBytes("Not Found")
        Send-HttpResponse $Stream 404 "Not Found" "text/plain; charset=utf-8" $Msg
      }
    } catch {
      # Ignore aborted client connections
    } finally {
      $Client.Close()
    }
  }
} finally {
  $Listener.Stop()
}
