/**
 * The Vale module's own editor checks, running in the frontend.
 *
 * The site ships the module's browser code with it (scripts/vale-browser.mjs
 * copies it in when the site is built): its CKEditor 5 plugin, the card that
 * explains a finding, the mapping from Vale's lines to the text, and
 * Drupal.vale.lint() with its Web Worker. That code expects to be on one of
 * Drupal's own pages, so this gives it what such a page would: the few Drupal
 * functions it calls, and drupalSettings.vale, built from what the module said
 * about each field when the site was built.
 *
 * Drupal.vale.lint() checks with Vale's WebAssembly build. While that loads,
 * or if it cannot, it asks the backend's /vale/check instead, with this
 * frontend's token, where the module supports that. With no backend the
 * WebAssembly build is the only checker, and the site works alone.
 *
 * Nothing loads until an editor asks, so a visitor never downloads Vale.
 */

/** Drupal.t: the placeholders the module uses, with nothing to translate. */
function translate(text, args = {}) {
  return String(text).replace(/[@%:][A-Za-z_]+/g, (key) =>
    Object.prototype.hasOwnProperty.call(args, key) ? String(args[key]) : key
  )
}

function debounce(callback, wait) {
  let timer = null
  return function debounced(...args) {
    clearTimeout(timer)
    timer = setTimeout(() => callback.apply(this, args), wait)
  }
}

/** Drupal.announce: read out by screen readers, through one live region. */
function announcer(document) {
  let region = null
  return (text) => {
    if (!region) {
      region = document.createElement('div')
      region.setAttribute('aria-live', 'polite')
      region.className = 'sr-only'
      document.body.appendChild(region)
    }
    region.textContent = ''
    setTimeout(() => {
      region.textContent = text
    }, 50)
  }
}

function loadScript(document, src) {
  return new Promise((resolve, reject) => {
    const script = document.createElement('script')
    script.src = src
    script.onload = resolve
    script.onerror = () => reject(new Error(`Vale could not load ${src}.`))
    document.head.appendChild(script)
  })
}

export default ({ app, store, $config }, inject) => {
  const settings = ($config && $config.vale) || {}
  const base = `${app.router.options.base || '/'}`.replace(/\/?$/, '/')
  const root = `${base}vale/${settings.version}/`
  const module = `${root}module/`

  let loading = null
  let plugin = null
  // Whether the module's code takes Drupal.vale.request, so its server check
  // can carry this frontend's sign-in. Vale 1.1.0 does not, and then the
  // server check is left out: it would only be refused.
  let serverCheck = false

  function backend() {
    const ice = app.$druxtIce
    if (!ice || !ice.state || ice.state.status !== 'connected' || !ice.state.url) return null
    return ice.state.url.replace(/\/+$/, '')
  }

  /**
   * Where the module's code looks for things.
   *
   * The worker always reads the rules built into the site. The backend serves
   * its own only to a signed-in session, and the worker asks without one.
   *
   * The server check is the backend's /vale/check when there is a backend and
   * the module lets this frontend send its token. Then no CSRF token is asked
   * for: there is no Drupal session, only the bearer token. Otherwise it is a
   * URL that fails at once, so the browser build always gives the answer.
   */
  function browserUrls() {
    const server = serverCheck ? backend() : null
    return {
      module: `${root}vale.wasm`,
      loader: `${root}wasm_exec.js`,
      worker: `${module}js/vale-worker.js`,
      engine: `${module}js/vale-engine.js`,
      common: `${module}js/vale-common.js`,
      config: `${root}config-LANGCODE.ini`,
      styles: `${root}styles.zip`,
      models: null,
      modelLanguages: [],
      check: server ? `${server}/vale/check` : 'about:blank',
      token: server ? null : 'about:blank',
    }
  }

  function load() {
    if (loading) return loading
    loading = (async () => {
      const response = await fetch(`${root}settings.json`)
      if (!response.ok) throw new Error('Vale is not part of this build.')
      const fields = await response.json()

      const Drupal = (window.Drupal = window.Drupal || {})
      Drupal.t = Drupal.t || translate
      Drupal.debounce = Drupal.debounce || debounce
      Drupal.announce = Drupal.announce || announcer(document)
      window.drupalSettings = window.drupalSettings || {}
      window.drupalSettings.vale = { ...fields, browser: browserUrls() }

      const style = document.createElement('link')
      style.rel = 'stylesheet'
      style.href = `${module}css/vale-findings.css`
      document.head.appendChild(style)

      // In order: each defines what the next one uses.
      for (const file of ['vale-common.js', 'vale-browser.js', 'vale-text.js', 'vale-card.js']) {
        await loadScript(document, `${module}js/${file}`)
      }

      // The module's request hook, where it has one: each server check goes
      // with the signed-in token, read when the check is sent, as tokens are
      // refreshed. Feature-detected after the module's code has loaded, as
      // setting it first would make it look supported.
      if (typeof Drupal.vale.request === 'function') {
        serverCheck = true
        Drupal.vale.request = (url, init = {}) => {
          const ice = app.$druxtIce
          const token = ice && ice.auth && ice.auth.token
          return fetch(url, {
            ...init,
            credentials: 'omit',
            headers: { ...(init.headers || {}), ...(token ? { Authorization: `Bearer ${token}` } : {}) },
          })
        }
      }

      // Every check also tells the cart what was found.
      const lint = Drupal.vale.lint
      Drupal.vale.lint = async (value) => {
        window.drupalSettings.vale.browser = browserUrls()
        const result = await lint(value)
        store.commit('vale/set', {
          type: value.resourceType || `${value.entityType}--${value.bundle}`,
          id: value.id,
          field: value.field,
          status: result.checked === false ? 'unchecked' : 'checked',
          alerts: result.alerts || [],
        })
        return result
      }
      return fields
    })()
    loading.catch(() => {
      loading = null
    })
    return loading
  }

  inject('vale', {
    /** Whether this build carries Vale at all. */
    get available() {
      return Boolean(settings.version) && typeof Worker !== 'undefined'
    },

    /** The module's settings for a field, or null when Vale does not check it. */
    async field(entityType, bundle, field) {
      if (!this.available) return null
      const loaded = await load().catch(() => null)
      return (loaded && loaded.fields && loaded.fields[`${entityType}.${bundle}.${field}`]) || null
    },

    /**
     * The module's CKEditor 5 plugin, for an editor built from Drupal's
     * CKEditor 5 build. Null when Vale is not part of this build.
     */
    async ckeditorPlugin() {
      if (!this.available) return null
      if (!plugin) {
        plugin = (async () => {
          await load()
          await loadScript(document, `${module}js/ckeditor5_plugins/valeFindings.js`)
          return window.CKEditor5.valeFindings.ValeFindings
        })()
        plugin.catch(() => {
          plugin = null
        })
      }
      return plugin.catch(() => null)
    },

    /** Check a value as the plugin does: `{ entityType, bundle, field, text, ... }`. */
    async check(value) {
      if (!this.available) throw new Error('Vale is not part of this build.')
      await load()
      return window.Drupal.vale.lint(value)
    },
  })
}
