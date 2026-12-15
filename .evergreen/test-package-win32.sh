#!/usr/bin/env bash
verify_exe_signature() {
  local exe="$1"
  powershell -NoProfile -Command "if ((Get-AuthenticodeSignature -LiteralPath '$(cygpath -w "$exe")').Status -ne 'Valid') { exit 1 }"
}

if echo "$ARTIFACT_URL" | grep -q .zip; then
  curl -sSfL "$ARTIFACT_URL" > mongosh.zip
  export ARTIFACT_PATH="$PWD/mongosh.zip"
  (cd /cygdrive/c/Program\ Files/ && rm -rf mongosh && mkdir mongosh && cd mongosh && unzip "$ARTIFACT_PATH" && mv -v */bin . && chmod -v +x bin/*)
  verify_exe_signature "/cygdrive/c/Program Files/mongosh/bin/mongosh.exe"
  export PATH="/cygdrive/c/Program Files/mongosh/bin:$PATH"
else
  curl -sSfL "$ARTIFACT_URL" > mongosh.msi
  export ARTIFACT_PATH="$(cygpath -w "$PWD/mongosh.msi")"
  (msiexec /i "$ARTIFACT_PATH" ALLUSERS=1 /qn && cd /cygdrive/c/Program\ Files/mongosh && chmod +x *.exe)
  verify_exe_signature "/cygdrive/c/Program Files/mongosh/mongosh.exe"
  export PATH="/cygdrive/c/Program Files/mongosh:$PATH"
fi
mongosh --smokeTests
(cd /cygdrive/c/Program\ Files/ && rm -rf mongosh)
