param(
  [Parameter(Mandatory = $true)]
  [string]$InputPdf,

  [Parameter(Mandatory = $true)]
  [string]$OutputDir
)

$ErrorActionPreference = 'Stop'

Add-Type -AssemblyName System.Runtime.WindowsRuntime
[Windows.Storage.StorageFile, Windows.Storage, ContentType = WindowsRuntime] | Out-Null
[Windows.Data.Pdf.PdfDocument, Windows.Data.Pdf, ContentType = WindowsRuntime] | Out-Null
[Windows.Storage.Streams.InMemoryRandomAccessStream, Windows.Storage.Streams, ContentType = WindowsRuntime] | Out-Null

$asTaskGeneric = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object {
    $_.Name -eq 'AsTask' -and
    $_.IsGenericMethod -and
    $_.GetParameters().Count -eq 1
  } |
  Select-Object -First 1

$asTaskAction = [System.WindowsRuntimeSystemExtensions].GetMethods() |
  Where-Object {
    $_.Name -eq 'AsTask' -and
    -not $_.IsGenericMethod -and
    $_.GetParameters().Count -eq 1 -and
    $_.GetParameters()[0].ParameterType.FullName -eq 'Windows.Foundation.IAsyncAction'
  } |
  Select-Object -First 1

function Wait-WinRtResult {
  param(
    [Parameter(Mandatory = $true)]$Operation,
    [Parameter(Mandatory = $true)][Type]$ResultType
  )

  $task = $asTaskGeneric.MakeGenericMethod($ResultType).Invoke($null, @($Operation))
  $task.Wait()
  return $task.Result
}

function Wait-WinRtAction {
  param([Parameter(Mandatory = $true)]$Operation)

  $task = $asTaskAction.Invoke($null, @($Operation))
  $task.Wait()
}

$resolvedPdf = (Resolve-Path -LiteralPath $InputPdf).Path
$resolvedOutput = [System.IO.Path]::GetFullPath($OutputDir)
[System.IO.Directory]::CreateDirectory($resolvedOutput) | Out-Null

$storageFile = Wait-WinRtResult `
  ([Windows.Storage.StorageFile]::GetFileFromPathAsync($resolvedPdf)) `
  ([Windows.Storage.StorageFile])
$pdf = Wait-WinRtResult `
  ([Windows.Data.Pdf.PdfDocument]::LoadFromFileAsync($storageFile)) `
  ([Windows.Data.Pdf.PdfDocument])

for ($index = 0; $index -lt $pdf.PageCount; $index += 1) {
  $page = $pdf.GetPage($index)
  $randomAccessStream = New-Object Windows.Storage.Streams.InMemoryRandomAccessStream
  try {
    Wait-WinRtAction ($page.RenderToStreamAsync($randomAccessStream))
    $randomAccessStream.Seek(0)
    $inputStream = [System.IO.WindowsRuntimeStreamExtensions]::AsStreamForRead($randomAccessStream)
    $outputPath = Join-Path $resolvedOutput ('page-{0}.png' -f ($index + 1))
    $outputStream = [System.IO.File]::Open(
      $outputPath,
      [System.IO.FileMode]::Create,
      [System.IO.FileAccess]::Write,
      [System.IO.FileShare]::None
    )
    try {
      $inputStream.CopyTo($outputStream)
    } finally {
      $outputStream.Dispose()
      $inputStream.Dispose()
    }
  } finally {
    $randomAccessStream.Dispose()
    $page.Dispose()
  }
}

Write-Output ("Rendered {0} pages to {1}" -f $pdf.PageCount, $resolvedOutput)
