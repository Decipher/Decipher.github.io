/**
 * Runs Vale's browser build in a Web Worker, so typing never waits on it.
 *
 * Messages in:
 *   { type: 'init', base, engine, version, backend }
 *     base: where the site serves the build, such as "/vale/3.29.0/".
 *     engine: the URL of vale-engine.js.
 *     backend: { url, token } while a backend is connected, else null.
 *   { type: 'lint', id, text, format, langcode }
 *
 * Messages out:
 *   { type: 'ready', source }         source is "backend" or "site"
 *   { type: 'alerts', id, alerts }
 *   { type: 'failed', id, message }   id is null when loading failed
 *
 * The rules come from the connected backend when there is one, so the browser
 * reads exactly what the save will be checked with. With no backend, or when
 * the backend will not give them, they come from the copy built into the site.
 */

/* eslint-env worker */
/* global importScripts, ValeSiteEngine, caches */
;(function (worker) {
  'use strict'

  var settings = null
  var source = 'site'
  var loading = null
  var configs = {}

  function siteUrl(file) {
    return settings.base + file
  }

  function backendUrl(path) {
    return settings.backend.url.replace(/\/+$/, '') + path
  }

  function backendGet(path, type) {
    var headers = {}
    if (settings.backend.token) headers.Authorization = 'Bearer ' + settings.backend.token
    return fetch(backendUrl(path), { headers: headers }).then(function (response) {
      if (!response.ok) throw new Error(path + ': HTTP ' + response.status)
      // A backend without the Vale module, or behind something that answers
      // every path, says 200 with a page. Only the module's answer will do.
      var contentType = response.headers.get('content-type') || ''
      var expected = type === 'text' ? 'text/plain' : 'zip'
      if (contentType.indexOf(expected) === -1) {
        throw new Error(path + ': ' + (contentType || 'no content type'))
      }
      return type === 'text' ? response.text() : response.arrayBuffer()
    })
  }

  function siteGet(file, type) {
    return fetch(siteUrl(file)).then(function (response) {
      if (!response.ok) throw new Error(file + ': HTTP ' + response.status)
      return type === 'text' ? response.text() : response.arrayBuffer()
    })
  }

  /**
   * The engine's bytes, kept in Cache Storage under its version.
   *
   * GitHub Pages lets a browser keep a file for ten minutes, and the engine is
   * 22 MB. The path names the version, so a cached copy is right for good.
   */
  function engineBytes() {
    var url = siteUrl('vale.wasm')
    if (typeof caches === 'undefined') return siteGet('vale.wasm')
    return caches
      .open('vale-' + settings.version)
      .then(function (cache) {
        return cache.match(url).then(function (hit) {
          if (hit) return hit.arrayBuffer()
          return fetch(url).then(function (response) {
            if (!response.ok) throw new Error('vale.wasm: HTTP ' + response.status)
            return cache.put(url, response.clone()).then(function () {
              return response.arrayBuffer()
            })
          })
        })
      })
      .catch(function () {
        return siteGet('vale.wasm')
      })
  }

  /** The styles: the backend's, else the site's copy. */
  function styles() {
    if (!settings.backend) return siteGet('styles.zip')
    return backendGet('/vale/styles').then(
      function (zip) {
        source = 'backend'
        return zip
      },
      function () {
        source = 'site'
        return siteGet('styles.zip')
      }
    )
  }

  /** A language's configuration, from wherever the styles came from. */
  function config(langcode) {
    var key = langcode || 'und'
    if (!configs[key]) {
      configs[key] = (
        source === 'backend'
          ? backendGet('/vale/config/' + encodeURIComponent(key), 'text')
          : siteGet('config-' + key + '.ini', 'text')
      ).catch(function () {
        // A language the site has no rules for is checked with the
        // undetermined language's, which is how the module treats it.
        if (key === 'und') throw new Error('No Vale configuration.')
        return siteGet('config-und.ini', 'text')
      })
      // A configuration that did not arrive is asked for again next time.
      configs[key].catch(function () {
        delete configs[key]
      })
    }
    return configs[key]
  }

  function load() {
    if (loading) return loading
    loading = (async function () {
      importScripts(siteUrl('wasm_exec.js'), settings.engine)
      var results = await Promise.all([engineBytes(), styles()])
      await ValeSiteEngine.start(results[0])
      ValeSiteEngine.addPackage('/styles', results[1])
      worker.postMessage({ type: 'ready', source: source })
    })()
    loading.catch(function (error) {
      // Not kept: a file that failed to arrive once may well arrive next time,
      // so the next check starts loading again.
      loading = null
      worker.postMessage({ type: 'failed', id: null, message: String((error && error.message) || error) })
    })
    return loading
  }

  worker.onmessage = async function (event) {
    var data = event.data || {}
    if (data.type === 'init') {
      settings = { base: data.base, engine: data.engine, version: data.version, backend: data.backend || null }
      load()
      return
    }
    if (data.type !== 'lint' || !settings) return
    try {
      await load()
      var ini = await config(data.langcode)
      var alerts = ValeSiteEngine.lint(String(data.text || ''), data.format === 'html' ? 'html' : 'txt', ini)
      worker.postMessage({ type: 'alerts', id: data.id, alerts: alerts })
    } catch (error) {
      worker.postMessage({ type: 'failed', id: data.id, message: String((error && error.message) || error) })
    }
  }
})(self)
