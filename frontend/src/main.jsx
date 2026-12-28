import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
// The self-hosted brand faces, before index.css so the @font-face rules exist by the time the
// first rule names the family (see fonts.css for the provenance and the regenerate recipe).
import './fonts.css'
import './index.css'
import './styles/mobileFit.css'
import './covex-instrument.css'
import './styles/covex-ds.css'
import './styles/siteCraft.css'
import './overlapSafe.css'
import './styles/textVisible.css'
import './styles/restoreChrome.css' // covexTheme.css is retired, do not reapply
import './styles/focusRing.css' // one focus ring for every field
import './styles/buttonSystem.css'
import './styles/welcomeNotice.css' // terms notice card (owner 2026-12-09 09:02)
import './styles/overlapShell.css' // t275u: header fit, footer padding, event fade
import './styles/designCalm.css'
import './styles/consistency.css' // one surface, heading and row style
import './styles/phaseOne.css'
import './styles/covexDefaultUpgrade.css'
import App from './App.jsx'
import ErrorBoundary from './components/ErrorBoundary.jsx'
import SiteUpdateNotice from './components/SiteUpdateNotice.jsx'
import { flagSiteUpdate } from './lib/siteUpdate.js'
import { watchWorkerReplacement } from './lib/siteWorkerUpdate.js'
import { restoreReturnPathOnBoot } from './lib/returnPath.js';
import { consumeWalletReturn } from './lib/walletReturn.js';
import { consumeUrlReturn } from './wallet/hosted/hostedProvider.js';
// a same-tab wallet connect comes back to the page it left with the answer in the
// address. Read it before anything renders so the page restores as connected.
consumeWalletReturn();
consumeUrlReturn();
// a page that opens inside the wallet window goes back to the event.
restoreReturnPathOnBoot();


// the root font size grows on 1080p and 4K screens (covex-ds.css). Publish the same factor as
// --cx-ui-scale so the live DAG frame can keep its coverage while its blocks grow with the interface.
function syncUiScale() {
  try {
    const px = parseFloat(getComputedStyle(document.documentElement).fontSize) || 16
    document.documentElement.style.setProperty('--cx-ui-scale', String(+(px / 16).toFixed(3)))
  } catch { /* style only */ }
}
syncUiScale()
let uiScaleFrame = 0
window.addEventListener('resize', () => {
  cancelAnimationFrame(uiScaleFrame)
  uiScaleFrame = requestAnimationFrame(syncUiScale)
})

// ThemeProvider is mounted ONCE, inside App (App.jsx), which wraps every theme
// consumer (ThemeToggle, DagBackground, the routed pages). Mounting it here too
// gave two independent theme states writing the same <html> class + localStorage
// key - a redundant second source of truth. Keep the single App-level mount.
createRoot(document.getElementById('root')).render(
  <StrictMode>
    <SiteUpdateNotice />
    <ErrorBoundary>
      <App />
    </ErrorBoundary>
  </StrictMode>,
)

// Keep drafts and wallet responses in the current document. After a
// controller swap, pause new approvals and let the visitor choose reload.
// PRODUCTION ONLY. On a dev origin the SW outlives the dev server it was installed
// from and answers Vite's own requests (/@vite/client, /src/main.jsx) out of cache or
// with the app shell, which white-screens the dev build for reasons nothing prints:
// the registration is `.catch(() => {})`, so it gives no signal either. Nothing here
// needs offline caching while a dev server is running.
if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  const workerUrl = new URL('/sw.js?site=11', window.location.origin)
  const hadController = !!navigator.serviceWorker.controller
  if (hadController && navigator.serviceWorker.controller.scriptURL !== workerUrl.href) flagSiteUpdate()
  let first = true
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (first) {
      first = false
      if (!hadController && navigator.serviceWorker.controller?.scriptURL !== workerUrl.href) flagSiteUpdate()
      if (!hadController) return
    }
    flagSiteUpdate()
  })
  navigator.serviceWorker.register(workerUrl.href, { updateViaCache: 'none' })
    .then(registration => watchWorkerReplacement(registration, navigator.serviceWorker, flagSiteUpdate))
    .catch(() => {})
} else if ('serviceWorker' in navigator) {
  // Dev: actively evict a worker a previous production build (or `vite preview`)
  // installed on this same origin. Leaving it registered is what made the guard
  // above necessary in the first place, and a developer has no way to guess that
  // a stale worker is why their edits stopped appearing.
  navigator.serviceWorker.getRegistrations?.()
    .then((regs) => regs.forEach((r) => r.unregister()))
    .catch(() => {})
}
