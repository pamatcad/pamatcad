param([Parameter(Mandatory)][string]$Path)

$ErrorActionPreference = 'Stop'
$file = Get-Item -LiteralPath $Path
# Tauri also calls the hook for NSIS plugins and unsigned resource DLLs.
if ($file.Extension -eq '.dll') { exit 0 }

# NSIS passes the embedded uninstaller to !uninstfinalize as a temporary file.
$uninstaller = $file.DirectoryName -eq $env:TMP -and $file.Name -match '^nst[0-9a-f]{1,4}\.tmp$'
if (!$uninstaller -and $file.Name -notin @(
    'pamatcad-editor.exe',
    "pamatcad-$env:TARGET.exe",
    "PamatCAD_$($env:RELEASE_VERSION)_x64-setup.exe"
)) {
    throw "Unexpected signing target $file"
}

$client = "$env:RUNNER_TEMP\signing"
$metadata = "$client\metadata.json"
@{
    Endpoint = 'https://neu.codesigning.azure.net/'
    CodeSigningAccountName = 'PamatCAD'
    CertificateProfileName = 'pamatcad-release'
    ExcludeCredentials = @(
        'EnvironmentCredential', 'ManagedIdentityCredential', 'WorkloadIdentityCredential',
        'SharedTokenCacheCredential', 'VisualStudioCredential', 'VisualStudioCodeCredential',
        'AzurePowerShellCredential', 'AzureDeveloperCliCredential', 'InteractiveBrowserCredential'
    )
} | ConvertTo-Json | Set-Content -LiteralPath $metadata -Encoding utf8NoBOM

$sdk = "${env:ProgramFiles(x86)}\Windows Kits\10\bin"
$tool = Get-ChildItem "$sdk\10.*\x64\signtool.exe" |
    Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
if (!$tool) { throw 'Windows SDK x64 SignTool missing' }
$output = & $tool.FullName sign /v /debug /fd SHA256 /tr http://timestamp.acs.microsoft.com /td SHA256 `
    /dlib "$client\bin\x64\Azure.CodeSigning.Dlib.dll" /dmdf $metadata $file.FullName 2>&1
if ($LASTEXITCODE -ne 0) {
    # Tauri reports only stderr on failure. SignTool also writes diagnostics to stdout.
    [Console]::Error.WriteLine(($output -join [Environment]::NewLine))
    throw "SignTool failed for $file with exit code $LASTEXITCODE"
}
$output | ForEach-Object { $_.ToString() }
