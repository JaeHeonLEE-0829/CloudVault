param([string]$dir)
Add-Type -AssemblyName System.Drawing
$sheet = [System.Drawing.Bitmap]::new((Join-Path $dir 'out\sheet.png'))
"sheet size: $($sheet.Width)x$($sheet.Height)"
$regions = Get-Content (Join-Path $dir 'out\regions.json') -Raw | ConvertFrom-Json
foreach ($r in $regions) {
  $rect = [System.Drawing.Rectangle]::new([int]$r.x, [int]$r.y, [int]$r.size, [int]$r.size)
  $part = $sheet.Clone($rect, [System.Drawing.Imaging.PixelFormat]::Format32bppArgb)
  $part.Save((Join-Path $dir ("out\" + $r.name + ".png")), [System.Drawing.Imaging.ImageFormat]::Png)
  $corner = $part.GetPixel(0, 0); $mid = $part.GetPixel([int]($r.size/2), [int]($r.size/2))
  "{0}: corner A={1} mid=#{2:x2}{3:x2}{4:x2} A={5}" -f $r.name, $corner.A, $mid.R, $mid.G, $mid.B, $mid.A
  $part.Dispose()
}
$sheet.Dispose()
