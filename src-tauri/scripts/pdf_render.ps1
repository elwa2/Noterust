param(
  [Parameter(Mandatory=$true)][string]$PdfPath,
  [Parameter(Mandatory=$true)][string]$OutDir,
  [int]$Dpi = 150
)
# Renders every PDF page to a PNG file with the Windows PDF engine
# (Windows.Data.Pdf). Output names are page-000001.png, page-000002.png ...
# Prints "COUNT n", then "PAGE i WxH" for each page, then "DONE n".
# Errors are written to stderr as "ERROR: <message>" with a non-zero exit code.

$ErrorActionPreference = 'Stop'
try {
  Add-Type -AssemblyName System.Runtime.WindowsRuntime | Out-Null
  [Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime] | Out-Null
  [Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null
  [Windows.Data.Pdf.PdfPageRenderOptions, Windows.Data.Pdf, ContentType = WindowsRuntime] | Out-Null
  [Windows.Graphics.Imaging.BitmapEncoder, Windows.Graphics.Imaging, ContentType = WindowsRuntime] | Out-Null

  $asTaskGeneric = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncOperation`1'
  })[0]
  $asTaskAction = ([System.WindowsRuntimeSystemExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsTask' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IAsyncAction'
  })[0]
  $asStreamRead = ([System.IO.WindowsRuntimeStreamExtensions].GetMethods() | Where-Object {
    $_.Name -eq 'AsStreamForRead' -and $_.GetParameters().Count -eq 1 -and $_.GetParameters()[0].ParameterType.Name -eq 'IInputStream'
  })[0]

  function Await($operation, [Type]$resultType) {
    $task = $asTaskGeneric.MakeGenericMethod($resultType).Invoke($null, @($operation))
    $task.Wait(-1) | Out-Null
    return $task.Result
  }
  function AwaitAction($action) {
    $task = $asTaskAction.Invoke($null, @($action))
    $task.Wait(-1) | Out-Null
  }

  if (-not (Test-Path -LiteralPath $OutDir)) {
    New-Item -ItemType Directory -Path $OutDir -Force | Out-Null
  }

  $full = [System.IO.Path]::GetFullPath($PdfPath)
  $file = Await ([Windows.Storage.StorageFile]::GetFileFromPathAsync($full)) ([Windows.Storage.StorageFile])
  $doc = Await ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($file)) ([Windows.Data.Pdf.PdfDocument])
  if ($doc.IsPasswordProtected) {
    [Console]::Error.WriteLine('ERROR: password')
    exit 2
  }

  $pageCount = [int]$doc.PageCount
  Write-Output "COUNT $pageCount"
  for ($i = 0; $i -lt $pageCount; $i++) {
    $page = $doc.GetPage([uint32]$i)
    try {
      # The page size is in DIPs (96 per inch).
      $scale = [double]$Dpi / 96.0
      $w = [double]$page.Size.Width * $scale
      $h = [double]$page.Size.Height * $scale
      # Huge pages are capped at 30 million pixels, like the original tool.
      $pixels = [math]::Max(1.0, $w * $h)
      $limit = 30000000.0
      if ($pixels -gt $limit) {
        $factor = [math]::Sqrt($limit / $pixels)
        $w = $w * $factor
        $h = $h * $factor
      }
      $opts = New-Object Windows.Data.Pdf.PdfPageRenderOptions
      $opts.DestinationWidth = [uint32][math]::Max(1, [math]::Round($w))
      $opts.DestinationHeight = [uint32][math]::Max(1, [math]::Round($h))
      $opts.BitmapEncoderId = [Windows.Graphics.Imaging.BitmapEncoder]::PngEncoderId

      $stream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
      try {
        AwaitAction ($page.RenderToStreamAsync($stream, $opts))
        $input = $stream.GetInputStreamAt(0)
        $net = $asStreamRead.Invoke($null, @($input))
        $outPath = Join-Path $OutDir ("page-{0:000000}.png" -f ($i + 1))
        $outStream = [System.IO.File]::Create($outPath)
        try {
          $net.CopyTo($outStream)
        } finally {
          $outStream.Dispose()
          $net.Dispose()
        }
      } finally {
        $stream.Dispose()
      }
      Write-Output "PAGE $($i + 1) $([math]::Round($w))x$([math]::Round($h))"
    } finally {
      $page.Dispose()
    }
  }
  Write-Output "DONE $pageCount"
  exit 0
} catch {
  [Console]::Error.WriteLine("ERROR: " + $_.Exception.Message)
  exit 1
}
