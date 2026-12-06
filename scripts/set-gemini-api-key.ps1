$ErrorActionPreference = 'Stop'
$secureKey = Read-Host 'Enter your Gemini API key' -AsSecureString
$keyPointer = [IntPtr]::Zero
$apiKey = $null

try {
    if ($secureKey.Length -eq 0) {
        throw 'The Gemini API key cannot be empty.'
    }

    $keyPointer = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secureKey)
    $apiKey = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($keyPointer).Trim()
    if ([string]::IsNullOrWhiteSpace($apiKey)) {
        throw 'The Gemini API key cannot be empty.'
    }

    [Environment]::SetEnvironmentVariable('GEMINI_API_KEY', $apiKey, 'User')
    Write-Host 'GEMINI_API_KEY was saved to your Windows user environment. Restart the terminal before starting the local app.'
}
finally {
    if ($keyPointer -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($keyPointer)
    }
    $apiKey = $null
    if ($null -ne $secureKey) {
        $secureKey.Dispose()
    }
}
