/**
 * Inline guard only for passive button discovery. Never use it for push,
 * submit/review, polling server results, downloads or draft application.
 * An allowed cross-origin child must keep its local fallback; a reachable
 * active top timer already scans same-origin children.
 */
export function passiveButtonTickSource(callback: 'injectButton' | 'ensureButton', topTimer?: '__salaryQuotaMatchTimer' | '__laojiuSalarySendReviewTimer'): string {
  const topGuard = topTimer ? `
    try {
      if (window.top && window.top !== window && window.top.document && window.top[${JSON.stringify(topTimer)}]) return
    } catch (error) { /* retain local fallback for isolated child frames */ }
  ` : ''
  return `function () {
    if (document.visibilityState === 'hidden' || window.__laojiuPortalPassiveVisible === false) return
    ${topGuard}
    ${callback}()
  }`
}
