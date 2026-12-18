import { app } from 'electron'
import { isIsolatedDevelopment } from './developmentIsolation'
import { developmentNetworkConfiguration } from './developmentNetworkPolicy'

// First import in main.ts: install before app.ready, sessions, windows or business initialization.
// This only configures this Electron process. It does not edit OS/proxy/VPN/firewall settings.
if (isIsolatedDevelopment()) {
  if (app.isReady()) throw new Error('开发网络隔离必须在 Electron ready 之前安装')
  const policy = developmentNetworkConfiguration(process.env.VITE_DEV_SERVER_URL)
  for (const name of ['no-proxy-server', 'proxy-pac-url', 'proxy-auto-detect']) {
    app.commandLine.removeSwitch(name)
  }
  app.commandLine.appendSwitch('proxy-server', policy.proxyServer)
  app.commandLine.appendSwitch('proxy-bypass-list', policy.proxyBypassList)
  app.commandLine.appendSwitch('host-resolver-rules', policy.resolverRules)
  app.commandLine.appendSwitch('disable-background-networking')
  app.commandLine.appendSwitch('disable-quic')
  app.commandLine.appendSwitch('dns-prefetch-disable')
  app.once('ready', () => app.configureHostResolver({ secureDnsMode: 'off', enableBuiltInResolver: false }))
  app.on('session-created', target => target.setSpellCheckerEnabled(false))
  app.on('web-contents-created', (_event, contents) => {
    contents.setWebRTCIPHandlingPolicy('disable_non_proxied_udp')
    contents.on('devtools-opened', () => contents.closeDevTools())
  })
}
