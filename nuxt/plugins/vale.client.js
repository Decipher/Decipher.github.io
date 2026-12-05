/**
 * Checks an author's text with Vale in the browser.
 *
 * `$vale.check(text, format, langcode)` resolves to Vale's alerts, or rejects
 * with the reason Vale did not run. Nothing loads until the first check, and
 * only the editing widgets ask, so a visitor never downloads Vale.
 *
 * The work happens in a Web Worker (static/vale-worker.js). It is started again
 * when the backend or the sign-in changes, so the rules always come from where
 * a save would be checked: the connected backend, or the copy built into the
 * site when there is none.
 */

export default ({ app, $config }, inject) => {
  const settings = ($config && $config.vale) || {}
  const base = `${app.router.options.base || '/'}`.replace(/\/?$/, '/')

  let worker = null
  let workerKey = null
  let failure = null
  let next = 0
  const pending = new Map()

  function backend() {
    const ice = app.$druxtIce
    if (!ice || !ice.state || ice.state.status !== 'connected' || !ice.state.url) return null
    return { url: ice.state.url, token: (ice.auth && ice.auth.token) || null }
  }

  function rejectAll(message) {
    for (const { reject } of pending.values()) reject(new Error(message))
    pending.clear()
  }

  function ensureWorker() {
    const target = backend()
    const key = JSON.stringify(target)
    if (worker && key === workerKey) return worker
    if (worker) {
      worker.terminate()
      rejectAll('Vale restarted.')
    }
    failure = null
    workerKey = key
    worker = new Worker(`${base}vale-worker.js`)
    worker.onmessage = ({ data }) => {
      if (data.type === 'failed' && data.id === null) {
        failure = data.message
        rejectAll(data.message)
        return
      }
      const request = pending.get(data.id)
      if (!request) return
      pending.delete(data.id)
      if (data.type === 'alerts') request.resolve(data.alerts)
      else request.reject(new Error(data.message))
    }
    worker.onerror = (event) => {
      failure = (event && event.message) || 'Vale could not start.'
      rejectAll(failure)
    }
    worker.postMessage({
      type: 'init',
      base: `${base}vale/${settings.version}/`,
      engine: `${base}vale-engine.js`,
      version: settings.version,
      backend: target,
    })
    return worker
  }

  inject('vale', {
    /** Whether this build carries Vale at all. */
    get available() {
      return Boolean(settings.version) && typeof Worker !== 'undefined'
    },

    check(text, format, langcode) {
      if (!this.available) return Promise.reject(new Error('Vale is not part of this build.'))
      const current = ensureWorker()
      if (failure) return Promise.reject(new Error(failure))
      const id = ++next
      return new Promise((resolve, reject) => {
        pending.set(id, { resolve, reject })
        current.postMessage({ type: 'lint', id, text, format, langcode: langcode || 'und' })
      })
    },
  })
}
