param([string]$Path)
Get-Process EXCEL -ErrorAction SilentlyContinue | Stop-Process -Force
Start-Sleep -Seconds 2
$xl = New-Object -ComObject Excel.Application
$xl.Visible = $true
$xl.DisplayAlerts = $false
$xl.AutomationSecurity = 3
Start-Sleep -Seconds 2
Write-Output "version=$($xl.Version)"
$wb = $null
try {
  $wb = $xl.Workbooks.Open($Path)
  Write-Output "opened=1 workbooks=$($xl.Workbooks.Count)"
  Write-Output "names=$($wb.Names.Count)"
  for ($i = 1; $i -le $wb.Names.Count; $i++) {
    $n = $wb.Names.Item($i)
    Write-Output ("  {0} => {1}" -f $n.Name, $n.RefersTo)
  }
} catch {
  Write-Output "ERR: $($_.Exception.Message)"
}
if ($wb -ne $null) { $wb.Close($false) }
$xl.Quit()
Start-Sleep -Seconds 1
