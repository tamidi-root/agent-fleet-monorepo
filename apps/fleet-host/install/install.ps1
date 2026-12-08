# fleet-host installer for Windows (docs/computer-registration.md §6). Run in PowerShell as Administrator:
#
#   irm __FLEET_HOST_BASE_URL__/install.ps1 | iex
#   & ([scriptblock]::Create((irm __FLEET_HOST_BASE_URL__/install.ps1))) -Force                 reinstall the latest release
#   & ([scriptblock]::Create((irm __FLEET_HOST_BASE_URL__/install.ps1))) -Uninstall [-Force]
#
# Installs only the binary into Program Files and adds it to PATH. It never touches registrations: computers
# are added with `fleet-host register --token …`. Works in Windows PowerShell 5.1 and PowerShell 7.
param([switch]$Force, [switch]$Uninstall)

& {
    param([bool]$Force, [bool]$Uninstall)

    $ErrorActionPreference = 'Stop'
    $ProgressPreference = 'SilentlyContinue'
    [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

    $BaseUrl = '__FLEET_HOST_BASE_URL__'
    # ECDSA P-256 key that signs each release's SHA256SUMS (filled in when the release is published)
    $PublicKeyX = '__FLEET_HOST_PUBLIC_KEY_X__'
    $PublicKeyY = '__FLEET_HOST_PUBLIC_KEY_Y__'

    $InstallDir = Join-Path $env:ProgramFiles 'fleet-host'
    $Bin = Join-Path $InstallDir 'fleet-host.exe'
    $StateRoot = Join-Path $env:ProgramData 'fleet-host'

    # throw, not exit: `irm | iex` runs in the caller's session, and exit would close it
    function Fail([string]$Message) { throw "fleet-host install: $Message" }

    $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
        Fail 'run PowerShell as Administrator, then run this again'
    }

    $cpu = if ($env:PROCESSOR_ARCHITEW6432) { $env:PROCESSOR_ARCHITEW6432 } else { $env:PROCESSOR_ARCHITECTURE }
    switch ($cpu) {
        'AMD64' { $arch = 'x64' }
        'ARM64' { $arch = 'arm64' }
        default { Fail "unsupported CPU: $cpu (x64 and arm64 only)" }
    }

    function Get-Computers {
        if (Test-Path $StateRoot) { Get-ChildItem -Path $StateRoot -Directory | ForEach-Object { $_.Name } }
    }

    function Get-FleetTasks {
        try { Get-ScheduledTask -TaskPath '\fleet-host\' -ErrorAction Stop } catch { @() }
    }

    function Set-MachinePath([string]$Dir, [bool]$Add) {
        $parts = @([Environment]::GetEnvironmentVariable('Path', 'Machine') -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ne $Dir.TrimEnd('\')) })
        if ($Add) { $parts += $Dir }
        [Environment]::SetEnvironmentVariable('Path', ($parts -join ';'), 'Machine')
        $session = @($env:Path -split ';' | Where-Object { $_ -and ($_.TrimEnd('\') -ne $Dir.TrimEnd('\')) })
        if ($Add) { $session += $Dir }
        $env:Path = $session -join ';'
    }

    # --- uninstall ----------------------------------------------------------------------------------------------
    if ($Uninstall) {
        $registered = @(Get-Computers)
        if ($registered.Count -gt 0) {
            if (-not $Force) {
                Fail ("computers are still registered on this machine: $($registered -join ', '). " +
                    'Remove each one first (fleet-host unregister <name>), or run with -Uninstall -Force.')
            }
            if (-not (Test-Path $Bin)) { Fail "fleet-host is missing, so the computers can't be removed. Reinstall it first." }
            # unregister refuses a computer an agent is using: take it back in the console first
            foreach ($name in $registered) {
                & $Bin unregister $name
                if ($LASTEXITCODE -ne 0) { Fail "$name was not removed; nothing was uninstalled" }
            }
        }
        if (Test-Path $InstallDir) { Remove-Item -Path $InstallDir -Recurse -Force }
        Set-MachinePath $InstallDir $false
        if ((Test-Path $StateRoot) -and -not (Get-ChildItem -Path $StateRoot -Force)) { Remove-Item -Path $StateRoot -Force }
        Write-Host 'fleet-host uninstalled'
        return
    }

    # --- install ------------------------------------------------------------------------------------------------
    if (-not $Force -and (Test-Path $Bin)) {
        $installed = $null
        try { $installed = (& $Bin --version 2>$null | Out-String).Trim() } catch { $installed = $null }
        if ($installed) {
            Set-MachinePath $InstallDir $true
            Write-Host "fleet-host $installed is already installed at $Bin, skipping."
            Write-Host "To reinstall: & ([scriptblock]::Create((irm $BaseUrl/install.ps1))) -Force"
            return
        }
    }

    $version = (Invoke-WebRequest -UseBasicParsing -Uri "$BaseUrl/fleet-host/latest-windows").Content
    if ($version -is [byte[]]) { $version = [Text.Encoding]::UTF8.GetString($version) }
    $version = "$version".Trim()
    if (-not $version) { Fail "could not read the latest windows version from $BaseUrl" }

    $file = "fleet-host-windows-$arch.zip"
    $release = "$BaseUrl/fleet-host/$version"
    $tmp = Join-Path ([IO.Path]::GetTempPath()) ("fleet-host-" + [Guid]::NewGuid().ToString('N'))
    New-Item -ItemType Directory -Path $tmp | Out-Null

    try {
        Write-Host "Downloading fleet-host $version (windows-$arch)..."
        Invoke-WebRequest -UseBasicParsing -Uri "$release/SHA256SUMS" -OutFile (Join-Path $tmp 'SHA256SUMS')
        Invoke-WebRequest -UseBasicParsing -Uri "$release/SHA256SUMS.p1363" -OutFile (Join-Path $tmp 'SHA256SUMS.p1363')
        Invoke-WebRequest -UseBasicParsing -Uri "$release/$file" -OutFile (Join-Path $tmp $file)

        # the checksums are signed by the release key (ECDSA P-256, raw r||s signature)
        # BCRYPT_ECCPUBLIC_BLOB: magic "ECS1" (P-256 public), key length 32, then X and Y
        [byte[]]$blob = @(0x45, 0x43, 0x53, 0x31, 0x20, 0x00, 0x00, 0x00) + [Convert]::FromBase64String($PublicKeyX) + [Convert]::FromBase64String($PublicKeyY)
        $key = [Security.Cryptography.CngKey]::Import($blob, [Security.Cryptography.CngKeyBlobFormat]::EccPublicBlob)
        $ecdsa = New-Object Security.Cryptography.ECDsaCng($key)
        $sums = [IO.File]::ReadAllBytes((Join-Path $tmp 'SHA256SUMS'))
        $signature = [IO.File]::ReadAllBytes((Join-Path $tmp 'SHA256SUMS.p1363'))
        if (-not $ecdsa.VerifyData($sums, $signature, [Security.Cryptography.HashAlgorithmName]::SHA256)) {
            Fail 'the release signature does not match; nothing was installed'
        }

        $expected = $null
        foreach ($line in ([Text.Encoding]::UTF8.GetString($sums) -split "`n")) {
            $fields = $line.Trim() -split '\s+'
            if ($fields.Count -ge 2 -and $fields[1].TrimStart('*') -eq $file) { $expected = $fields[0].ToLower() }
        }
        $actual = (Get-FileHash -Algorithm SHA256 -Path (Join-Path $tmp $file)).Hash.ToLower()
        if (-not $expected -or $expected -ne $actual) { Fail 'the download does not match its checksum; nothing was installed' }

        Expand-Archive -Path (Join-Path $tmp $file) -DestinationPath (Join-Path $tmp 'out') -Force
        $new = Join-Path $tmp 'out\fleet-host.exe'
        & $new --version | Out-Null
        if ($LASTEXITCODE -ne 0) { Fail 'the downloaded binary does not run on this machine' }

        # a running computer holds the binary open: stop its task while the file is replaced, then start it again
        $tasks = @(Get-FleetTasks | Where-Object { $_.State -eq 'Running' })
        foreach ($task in $tasks) { Stop-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName }

        New-Item -ItemType Directory -Path $InstallDir -Force | Out-Null
        Copy-Item -Path $new -Destination "$Bin.new" -Force
        Move-Item -Path "$Bin.new" -Destination $Bin -Force

        foreach ($task in $tasks) { Start-ScheduledTask -TaskPath $task.TaskPath -TaskName $task.TaskName }
        Set-MachinePath $InstallDir $true
    }
    finally {
        Remove-Item -Path $tmp -Recurse -Force -ErrorAction SilentlyContinue
    }

    Write-Host "fleet-host $version installed at $Bin"
    Write-Host 'Next: fleet-host register --token <token>   (Settings -> Computers -> Add computer)'
} $Force.IsPresent $Uninstall.IsPresent
