# Packs square PNGs into one .ico: 256 px stays PNG, smaller sizes become 32-bit BMP entries (with an AND mask),
# which every Windows icon reader understands. Usage: make-ico.ps1 -out <file.ico> -pngs "<size>=<path>;<size>=<path>;..."
param([string]$out, [string]$pngs)
Add-Type -AssemblyName System.Drawing

$entries = @()
foreach ($spec in $pngs.Split(";")) {
  $size, $file = $spec.Split('=', 2)
  $size = [int]$size
  if ($size -ge 256) {
    $data = [System.IO.File]::ReadAllBytes($file)
  } else {
    $bmp = [System.Drawing.Bitmap]::new($file)
    if ($bmp.Width -ne $size -or $bmp.Height -ne $size) { throw "$file is $($bmp.Width)x$($bmp.Height), not $size" }
    $rect = [System.Drawing.Rectangle]::new(0, 0, $size, $size)
    $lock = $bmp.LockBits($rect, [System.Drawing.Imaging.ImageLockMode]::ReadOnly, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
    $raw = [byte[]]::new($lock.Stride * $size)
    [System.Runtime.InteropServices.Marshal]::Copy($lock.Scan0, $raw, 0, $raw.Length)
    $bmp.UnlockBits($lock)
    $bmp.Dispose()
    $rowBytes = $size * 4
    $maskRow = [int]([math]::Ceiling($size / 32.0) * 4)
    $ms = [System.IO.MemoryStream]::new()
    $bw = [System.IO.BinaryWriter]::new($ms)
    # BITMAPINFOHEADER: the height counts the color rows and the mask rows.
    $bw.Write([int32]40); $bw.Write([int32]$size); $bw.Write([int32]($size * 2))
    $bw.Write([int16]1); $bw.Write([int16]32); $bw.Write([int32]0)
    $bw.Write([int32]($rowBytes * $size + $maskRow * $size))
    $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([int32]0); $bw.Write([int32]0)
    # Color rows bottom-up, BGRA (the memory order of Format32bppArgb).
    for ($y = $size - 1; $y -ge 0; $y--) { $bw.Write($raw, $y * $lock.Stride, $rowBytes) }
    # AND mask bottom-up: 1 = transparent pixel.
    for ($y = $size - 1; $y -ge 0; $y--) {
      $row = [byte[]]::new($maskRow)
      for ($x = 0; $x -lt $size; $x++) {
        if ($raw[$y * $lock.Stride + $x * 4 + 3] -eq 0) { $row[[int][math]::Floor($x / 8)] = $row[[int][math]::Floor($x / 8)] -bor (0x80 -shr ($x % 8)) }
      }
      $bw.Write($row)
    }
    $bw.Flush()
    $data = $ms.ToArray()
  }
  $entries += [pscustomobject]@{ size = $size; data = $data }
}

$fs = [System.IO.File]::Create($out)
$w = [System.IO.BinaryWriter]::new($fs)
$w.Write([int16]0); $w.Write([int16]1); $w.Write([int16]$entries.Count)
$offset = 6 + 16 * $entries.Count
foreach ($e in $entries) {
  $dim = if ($e.size -ge 256) { 0 } else { $e.size }
  $w.Write([byte]$dim); $w.Write([byte]$dim); $w.Write([byte]0); $w.Write([byte]0)
  $w.Write([int16]1); $w.Write([int16]32); $w.Write([int32]$e.data.Length); $w.Write([int32]$offset)
  $offset += $e.data.Length
}
foreach ($e in $entries) { $w.Write($e.data) }
$w.Flush(); $fs.Dispose()
"wrote $out ($((Get-Item $out).Length) bytes, $($entries.Count) sizes: $(($entries | ForEach-Object size) -join ','))"
