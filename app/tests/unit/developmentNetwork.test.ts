import { describe, expect, it } from 'vitest'
import { developmentNetworkConfiguration, DEVELOPMENT_BLOCK_PROXY } from '../../src/main/config/developmentNetworkPolicy'

describe('R-GZ-DEV-NET-20261018 Chromium network boundary', () => {
  it('allows only the exact Vite port and removes implicit local/link-local bypass', () => {
    const policy = developmentNetworkConfiguration('http://127.0.0.1:5179/')
    expect(policy.proxyServer).toBe(DEVELOPMENT_BLOCK_PROXY)
    expect(policy.proxyBypassList).toBe('<-loopback>;127.0.0.1:5179')
    expect(policy.resolverRules).toBe('MAP * ^NOTFOUND, EXCLUDE 127.0.0.1')
    expect(policy.proxyServer).not.toContain('direct://')
  })
  it('has no bypass when running local built assets', () => {
    expect(developmentNetworkConfiguration(undefined).proxyBypassList).toBe('<-loopback>')
  })
  it.each(['http://127.0.0.1:0', 'http://localhost:0', 'http://[::1]:0', 'https://example.invalid', 'http://localhost.evil.invalid:5179', 'http://user:secret@127.0.0.1:5179', 'file:///index.html', 'http://127.0.0.1:5179/?proxy=remote', 'http://127.0.0.1:5179/other'])('rejects unsafe development origin %s', value => {
    expect(() => developmentNetworkConfiguration(value)).toThrow()
  })
  it('supports exact IPv6 loopback and effective default port without wildcard', () => {
    expect(developmentNetworkConfiguration('http://[::1]:5179').proxyBypassList).toBe('<-loopback>;[::1]:5179')
    expect(developmentNetworkConfiguration('http://[::1]:5179').resolverRules).toBe('MAP * ^NOTFOUND, EXCLUDE ::1')
    expect(developmentNetworkConfiguration('http://localhost').proxyBypassList).toBe('<-loopback>;localhost:80')
  })
})
