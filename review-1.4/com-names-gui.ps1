param([string]$Path)
Get-Process EXCEL -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2

$exe = @(
  'C:\Program Files\Microsoft Office\root\Office16\EXCEL.EXE',
  'C:\Program Files (x86)\Microsoft Office\root\Office16\EXCEL.EXE'
) | Where-Object { Test-Path $_ } | Select-Object -First 1
Write-Output "excel_exe=$exe"

Start-Process -FilePath $exe -ArgumentList ('"{0}"' -f $Path)
Start-Sleep -Seconds 12

$xl = [Runtime.InteropServices.Marshal]::GetActiveObject('Excel.Application')
Write-Output "attached version=$($xl.Version) workbooks=$($xl.Workbooks.Count)"

$wb = $xl.Workbooks.Item(1)
Write-Output "opened=$($wb.Name)"
Write-Output "names=$($wb.Names.Count)"
for ($i = 1; $i -le $wb.Names.Count; $i++) {
  $n = $wb.Names.Item($i)
  Write-Output ("  {0} => {1}" -f $n.Name, $n.RefersTo)
}
Write-Output ("sheets=" + $wb.Sheets.Count)
Write-Output ("A1=" + $wb.Sheets.Item(1).Range('A1').Value2)
