# The uninstaller runs this to take out of the user PATH the entries that Install in Settings added.
# DesktopCliCommand lists them under HKCU\Software\Ciel\CliPathEntries.
$ErrorActionPreference = 'Stop'
$user = [Microsoft.Win32.Registry]::CurrentUser
$owned = $user.OpenSubKey('Software\Ciel\CliPathEntries')
if ($null -eq $owned) { exit 0 }
$added = @($owned.GetValueNames() | ForEach-Object { $_.TrimEnd('\', '/') })
$owned.Close()

# Keep REG_EXPAND_SZ and unexpanded %VAR% entries as they are.
$environment = $user.OpenSubKey('Environment', $true)
if ($null -ne $environment -and $environment.GetValueNames() -contains 'Path') {
  $kind = $environment.GetValueKind('Path')
  $entries = ([string]$environment.GetValue('Path', '', 'DoNotExpandEnvironmentNames')) -split ';'
  $kept = @($entries | Where-Object { $added -notcontains $_.TrimEnd('\', '/') })
  if ($kept.Count -ne $entries.Count) {
    $environment.SetValue('Path', ($kept -join ';'), $kind)
    Add-Type -Namespace Ciel -Name Env -MemberDefinition '[DllImport("user32.dll", CharSet = CharSet.Unicode)] public static extern System.IntPtr SendMessageTimeout(System.IntPtr hWnd, uint Msg, System.UIntPtr wParam, string lParam, uint fuFlags, uint uTimeout, out System.UIntPtr lpdwResult);'
    $result = [System.UIntPtr]::Zero
    [void][Ciel.Env]::SendMessageTimeout([System.IntPtr]0xffff, 0x1A, [System.UIntPtr]::Zero, 'Environment', 2, 5000, [ref]$result)
  }
}

$user.DeleteSubKeyTree('Software\Ciel\CliPathEntries', $false)
$ciel = $user.OpenSubKey('Software\Ciel')
if ($null -ne $ciel -and $ciel.SubKeyCount -eq 0 -and $ciel.ValueCount -eq 0) {
  $ciel.Close()
  $user.DeleteSubKey('Software\Ciel', $false)
}
