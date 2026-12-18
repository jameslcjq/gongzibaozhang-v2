param([Parameter(Mandatory=$true)][string]$Path)
$ErrorActionPreference = 'Stop'
$artifact = Get-Item -LiteralPath $Path
$signature = Get-AuthenticodeSignature -LiteralPath $artifact.FullName
if ($signature.Status -ne 'Valid') {
  throw "安装包签名校验失败：$($signature.Status)；不能作为正式发布包。"
}
[pscustomobject]@{
  Path = $artifact.FullName
  Bytes = $artifact.Length
  Modified = $artifact.LastWriteTime.ToString('o')
  SHA256 = (Get-FileHash -LiteralPath $artifact.FullName -Algorithm SHA256).Hash
  Signature = $signature.Status
  Signer = $signature.SignerCertificate.Subject
}
