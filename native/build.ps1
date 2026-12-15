param([switch]$Windows)
$ErrorActionPreference='Stop'
Push-Location $PSScriptRoot
try {
    $env:CARGO_TARGET_AARCH64_UNKNOWN_LINUX_MUSL_LINKER='rust-lld'
    cargo build --locked --release --target aarch64-unknown-linux-musl
    if ($LASTEXITCODE) { throw 'Native build failed' }
    if ($Windows) {
        dotnet build windows -c Release --nologo
        if ($LASTEXITCODE) { throw 'Windows helper build failed' }
        dotnet build cursor-usage -c Release --nologo
        if ($LASTEXITCODE) { throw 'Cursor reader build failed' }
        dotnet build muse-window -c Release --nologo
        if ($LASTEXITCODE) { throw 'Muse window build failed' }
    }
} finally { Pop-Location }
