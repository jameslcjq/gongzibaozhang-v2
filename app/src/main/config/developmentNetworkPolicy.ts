export const DEVELOPMENT_BLOCK_PROXY = 'http://gzbz-isolation-block.invalid:9'

/** No wildcard, credentials, remote host, or system-proxy fallback. */
export function developmentNetworkConfiguration(serverUrl: string | undefined) {
  let devUrl: URL | null = null
  if (serverUrl) {
    devUrl = new URL(serverUrl)
    if (!['http:', 'https:'].includes(devUrl.protocol) ||
        !['localhost', '127.0.0.1', '[::1]'].includes(devUrl.hostname) ||
        devUrl.port === '0' || devUrl.username || devUrl.password || devUrl.search || devUrl.hash ||
        (devUrl.pathname !== '/' && devUrl.pathname !== '')) {
      throw new Error('开发服务器必须是无凭据的明确本机回环来源')
    }
  }
  const port = devUrl ? devUrl.port || (devUrl.protocol === 'https:' ? '443' : '80') : ''
  return {
    proxyServer: DEVELOPMENT_BLOCK_PROXY,
    // Remove Chromium implicit localhost/link-local bypass before adding the ONE development origin.
    proxyBypassList: '<-loopback>' + (devUrl ? ';' + devUrl.hostname + ':' + port : ''),
    // Electron 42 / Chromium 148 uses ^NOTFOUND, not the historical tilde spelling.
    resolverRules: 'MAP * ^NOTFOUND' + (devUrl ? ', EXCLUDE ' + devUrl.hostname.replace(/^\[|\]$/g, '') : ''),
    devUrl
  }
}
