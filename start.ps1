# Installs and runs STACNotator on Windows without Docker or WSL. Start it with start.cmd.
# Everything it installs, and the database, live in .local\. This is start.sh for Windows;
# keep the two in step. Must stay compatible with Windows PowerShell 5.1.
$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'

$MicromambaVersion = '2.10.0-1'
$MicromambaSha256 = '6435D25936A58E4C23C83429F5E9D925405929725A10107AA2C6B38527EADB79'
$PostgisVersion = '3.7.0'
$PostgisSha256 = 'D7E6F505F44E8AE1668A87B79104713FE39FE8EF3DBB4CEE5ECE9B32874A654A'

function Get-Port($name, $default) {
    $value = [Environment]::GetEnvironmentVariable($name)
    if ($value) { [int]$value } else { $default }
}
$ports = [ordered]@{
    FRONTEND_PORT = Get-Port 'FRONTEND_PORT' 5173
    BACKEND_PORT  = Get-Port 'BACKEND_PORT' 8000
    POSTGRES_PORT = Get-Port 'POSTGRES_PORT' 5433
}

$root = $PSScriptRoot
$local = "$root\.local"
$condaEnv = "$local\env"
$postgis = "$local\postgis-$PostgisVersion"
$pgData = "$local\data\postgres"
$seeded = "$local\data\seeded"
$system = "$env:SystemRoot\System32"

function Say($message) { Write-Host "`n==> $message" }
function Assert-Ok($message) { if ($LASTEXITCODE -ne 0) { throw $message } }
function Get-Download($url, $path) {
    & "$system\curl.exe" -fL --retry 3 --progress-bar -o "$path.part" $url
    Assert-Ok "Could not download $url"
    Move-Item -Force "$path.part" $path
}
function Assert-Checksum($path, $sha256) {
    if ((Get-FileHash $path -Algorithm SHA256).Hash -ne $sha256) {
        Remove-Item $path
        throw "The download $(Split-Path -Leaf $path) does not have the expected checksum."
    }
}
# PostgreSQL gets a console of its own: closing this window would otherwise kill it mid-write.
function Start-Postgres {
    $options = "-p $($ports.POSTGRES_PORT) -c listen_addresses=127.0.0.1"
    $process = Start-Process "$condaEnv\Library\bin\pg_ctl.exe" -WindowStyle Hidden -PassThru -ArgumentList `
        "-D `"$pgData`" -l `"$local\postgres.log`" -s -w start -o `"$options`""
    $null = $process.Handle
    $process.WaitForExit()
    if ($process.ExitCode -ne 0) { throw "PostgreSQL did not start. See $local\postgres.log" }
}
function Stop-Postgres {
    $pgCtl = "$condaEnv\Library\bin\pg_ctl.exe"
    if (-not (Test-Path $pgCtl) -or -not (Test-Path "$pgData\postmaster.pid")) { return }
    & $pgCtl -D $pgData status | Out-Null
    if ($LASTEXITCODE -eq 0) { & $pgCtl -D $pgData -s -m fast stop }
}

$lock = $null
$backend = $null
$frontend = $null
$failed = $false
try {
    New-Item -ItemType Directory -Force "$local\data", "$local\bin" | Out-Null
    try { $lock = [IO.File]::Open("$local\start.lock", 'OpenOrCreate', 'ReadWrite', 'None') }
    catch { throw 'STACNotator is already starting or running from this folder.' }

    # Closing the window instead of pressing Ctrl+C leaves the database running.
    Stop-Postgres

    $listening = [Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners().Port
    foreach ($name in $ports.Keys) {
        if ($listening -contains $ports[$name]) {
            throw "Port $($ports[$name]) is in use. Stop what uses it, or set the environment variable $name to another port."
        }
    }

    # An activated conda environment points these at its own, possibly incompatible, files.
    foreach ($name in 'PROJ_DATA', 'PROJ_LIB', 'GDAL_DATA', 'PYTHONPATH', 'PYTHONHOME') {
        Remove-Item "Env:$name" -ErrorAction SilentlyContinue
    }
    # PostGIS comes after conda, whose libcurl it needs, and before anything else that
    # may bring its own copies of the same libraries.
    $env:PATH = "$condaEnv;$condaEnv\Library\bin;$condaEnv\Scripts;$postgis\bin;$env:PATH"

    $wanted = (Get-Content -Raw "$root\environment-windows.yml") + "postgis $PostgisVersion"
    $stamp = "$condaEnv\installed.txt"
    if (-not (Test-Path $stamp) -or [IO.File]::ReadAllText($stamp) -ne $wanted) {
        Say 'Installing PostgreSQL, Python and Node.js from conda-forge'
        $micromamba = "$local\bin\micromamba-$MicromambaVersion.exe"
        if (-not (Test-Path $micromamba)) {
            Get-Download "https://github.com/mamba-org/micromamba-releases/releases/download/$MicromambaVersion/micromamba-win-64.exe" $micromamba
        }
        Assert-Checksum $micromamba $MicromambaSha256
        if (Test-Path $condaEnv) { Remove-Item -Recurse -Force $condaEnv }
        & $micromamba create --yes --quiet --no-rc --platform win-64 --root-prefix "$local\micromamba" `
            --prefix $condaEnv --file "$root\environment-windows.yml"
        Assert-Ok 'Could not install the conda-forge packages.'

        Say 'Installing PostGIS'
        $bundle = "postgis-bundle-pg16-${PostgisVersion}x64"
        $zip = "$local\$bundle.zip"
        $site = 'https://download.osgeo.org/postgis/windows/pg16'
        # A release moves to archive/ when the next one comes out.
        try { Get-Download "$site/$bundle.zip" $zip }
        catch { Get-Download "$site/archive/$bundle.zip" $zip }
        Assert-Checksum $zip $PostgisSha256
        New-Item -ItemType Directory -Force $postgis | Out-Null
        & "$system\tar.exe" -xf $zip -C $postgis --strip-components 1 "$bundle/bin/*.dll" `
            "$bundle/lib/postgis-3.dll" "$bundle/share/extension/postgis.control" `
            "$bundle/share/extension/postgis--*" "$bundle/share/contrib/*/proj/*"
        Assert-Ok 'Could not unpack PostGIS.'
        Remove-Item $zip
        Copy-Item "$postgis\lib\postgis-3.dll" "$condaEnv\Library\lib"
        Copy-Item "$postgis\share\extension\*" "$condaEnv\Library\share\extension"
        [IO.File]::WriteAllText($stamp, $wanted)
    }

    Say 'Checking application packages'
    $env:UV_PROJECT_ENVIRONMENT = "$local\venv"
    $env:UV_PYTHON = "$condaEnv\python.exe"
    $env:PYTHONUTF8 = '1'
    Set-Location "$root\backend"
    # "uv sync" always downloads from the PyPI addresses in uv.lock. Installing an export of
    # it checks the same hashes but honors a configured index, which company networks may need.
    $requirements = "$local\requirements.txt"
    uv.exe export --frozen --no-dev --no-emit-project --quiet --output-file $requirements
    Assert-Ok 'Could not read uv.lock.'
    uv.exe venv --allow-existing --quiet $env:UV_PROJECT_ENVIRONMENT
    Assert-Ok 'Could not create the Python environment.'
    uv.exe pip sync --quiet --require-hashes --python "$local\venv\Scripts\python.exe" $requirements
    Assert-Ok 'Could not install the backend packages.'
    Set-Location "$root\frontend"
    $installed = Get-Item 'node_modules\.package-lock.json' -Force -ErrorAction SilentlyContinue
    if (-not $installed -or $installed.LastWriteTime -le (Get-Item 'package-lock.json').LastWriteTime) {
        npm.cmd ci --omit=dev --no-audit --no-fund
        Assert-Ok 'Could not install the frontend packages.'
    }

    $env:DBNAME = $env:DBUSER = 'stacnotator'
    $env:DBPASS = $env:PGPASSWORD = 'devpassword'
    $env:DBHOST = '127.0.0.1'
    $env:DBPORT = $ports.POSTGRES_PORT
    # Otherwise psql starts a Kerberos helper that outlives it and locks files in .local.
    $env:PGGSSENCMODE = 'disable'
    $env:ENVIRONMENT = 'development'
    $env:AUTH_PROVIDER = $env:VITE_AUTH_MODE = 'local'
    $env:CORS_ORIGINS = "http://localhost:$($ports.FRONTEND_PORT)"
    $env:VITE_API_BASE_URL = "http://localhost:$($ports.BACKEND_PORT)"

    Say 'Starting the database'
    if (-not (Test-Path "$pgData\PG_VERSION")) {
        $passwordFile = "$local\password"
        [IO.File]::WriteAllText($passwordFile, $env:DBPASS)
        # Moved into place once complete, so that an interrupted first start can be repeated.
        if (Test-Path "$pgData.new") { Remove-Item -Recurse -Force "$pgData.new" }
        initdb.exe -D "$pgData.new" --username=$env:DBUSER --pwfile=$passwordFile --auth=scram-sha-256 `
            --encoding=UTF8 --locale=en-US | Out-Null
        Assert-Ok 'Could not create the database.'
        Remove-Item $passwordFile
        Move-Item "$pgData.new" $pgData
    }
    # Only for PostGIS: the Python packages bring their own, different, PROJ files.
    $env:PROJ_DATA = (Get-Item "$postgis\share\contrib\*\proj").FullName
    Start-Postgres
    Remove-Item Env:PROJ_DATA
    $connection = '-h', $env:DBHOST, '-p', $env:DBPORT, '-U', $env:DBUSER
    $exists = psql.exe @connection -d postgres -tAc "SELECT 1 FROM pg_database WHERE datname = '$env:DBNAME'"
    Assert-Ok 'Could not connect to the database.'
    if ($exists -ne '1') {
        createdb.exe @connection $env:DBNAME
        Assert-Ok 'Could not create the database.'
    }

    Set-Location "$root\backend"
    $python = "$local\venv\Scripts\python.exe"
    & $python -m alembic upgrade head
    Assert-Ok 'Could not update the database.'
    if (-not (Test-Path $seeded)) {
        Say 'Creating the sample campaigns'
        & $python seed_dev_data.py
        Assert-Ok 'Could not create the sample campaigns. This needs internet access; start again to retry.'
        New-Item -ItemType File $seeded | Out-Null
    }

    Say 'Starting the application'
    # No --reload: on Windows it restarts by sending Ctrl+C, which would stop this script too.
    $backend = Start-Process $python -NoNewWindow -PassThru -WorkingDirectory "$root\backend" -ArgumentList `
        "-m uvicorn src.main:app --host 127.0.0.1 --port $($ports.BACKEND_PORT)"
    while ($true) {
        if ($backend.HasExited) { throw 'The backend did not start; see the messages above.' }
        & "$system\curl.exe" -fs --noproxy "*" -o NUL "http://127.0.0.1:$($ports.BACKEND_PORT)/readyz"
        if ($LASTEXITCODE -eq 0) { break }
        Start-Sleep 1
    }

    # Without --host the dev server listens on every interface, and local sign-in makes
    # every visitor an administrator.
    $url = "http://localhost:$($ports.FRONTEND_PORT)"
    $frontend = Start-Process "$condaEnv\node.exe" -NoNewWindow -PassThru -WorkingDirectory "$root\frontend" -ArgumentList `
        "node_modules/vite/bin/vite.js --host 127.0.0.1 --port $($ports.FRONTEND_PORT) --open $url"

    Say "STACNotator is running at $url (Ctrl+C stops it)"
    while (-not $backend.HasExited -and -not $frontend.HasExited) { Start-Sleep 1 }
    throw 'The backend or frontend stopped; see the messages above.'
}
catch {
    Write-Host "`nError: $($_.Exception.Message)" -ForegroundColor Red
    $failed = $true
}
finally {
    foreach ($process in $frontend, $backend) {
        if ($process -and -not $process.HasExited) {
            & "$system\taskkill.exe" /T /F /PID $process.Id | Out-Null
        }
    }
    if ($lock) {
        Stop-Postgres
        $lock.Dispose()
    }
}
if ($failed) { exit 1 }
