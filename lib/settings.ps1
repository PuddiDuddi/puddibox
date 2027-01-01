# Settings shared with the VS Code extension: %USERPROFILE%\puddibox\settings.json.
# The file has a fixed place; vscext/src/home.ts reads and writes the same one.
function Get-PuddiboxSettings {
    $file = Join-Path $env:USERPROFILE 'puddibox\settings.json'
    if (-not (Test-Path -LiteralPath $file)) { return [pscustomobject]@{} }
    try { return Get-Content -Raw -Encoding UTF8 -LiteralPath $file | ConvertFrom-Json }
    catch { throw "Cannot read ${file}: $($_.Exception.Message)" }
}

# Folder with session state, allowlists and Windows tools.
function Get-DataDir {
    $dir = (Get-PuddiboxSettings).dataDir
    if (-not $dir) { return Join-Path $env:USERPROFILE 'puddibox' }
    if ("$dir" -notmatch '^[A-Za-z]:\\[^<>:"|?*\r\n]*$' -or "$dir".Split('\') -contains '..') {
        throw "settings.json: dataDir must be a full path on a local drive, not '$dir'."
    }
    # Without the drive a new, empty state would hide the old one.
    if (-not (Test-Path -LiteralPath $dir -PathType Container)) { throw "The data folder $dir is not there. Connect the drive, or change it in the puddibox Settings page." }
    return "$dir".TrimEnd('\')
}
