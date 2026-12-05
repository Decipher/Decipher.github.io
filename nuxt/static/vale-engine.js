/**
 * Loads Vale's browser build once, and lints with it.
 *
 * A plain script, not a module, so a Web Worker can importScripts() it and a
 * Node test can load it the same way. It defines ValeSiteEngine on the global
 * object. wasm_exec.js, from the release archive, must be loaded first: it
 * defines Go.
 *
 * The loading and the calls follow lib/engine.ts of vale-cli/vale-web
 * (https://github.com/vale-cli/vale-web, commit 4a0732a0, MIT License,
 * Copyright (c) 2024 Joseph Kato), and Vale's documented WebAssembly API,
 * https://docs.vale.sh/topics/wasm.
 */

/* global globalThis */
;(function (root) {
  'use strict'

  var started = null

  /** Start the module from its bytes. Resolves once its functions exist. */
  function start(bytes) {
    if (started) return started
    started = (async function () {
      var go = new root.Go()
      var source = await WebAssembly.instantiate(bytes, go.importObject)

      // main() installs the functions and then waits forever. Its promise
      // settles only if the module dies, which is what we want to hear about.
      var died = null
      go.run(source.instance).then(
        function () {
          died = new Error('vale.wasm exited')
        },
        function (error) {
          died = error
        }
      )

      for (var i = 0; i < 300 && typeof root.ValeLint !== 'function'; i++) {
        if (died) throw died
        await new Promise(function (resolve) {
          setTimeout(resolve, 10)
        })
      }
      if (typeof root.ValeLint !== 'function') throw died || new Error('vale.wasm did not start')
    })()
    started.catch(function () {
      started = null
    })
    return started
  }

  function unwrap(result) {
    if (result && result.error) throw new Error(result.error)
    return result || {}
  }

  /**
   * What Vale is given for a field's text, and how to read its answer.
   *
   * Vale reads only the block content of an HTML document, so a fragment such
   * as "Some <em>text</em>" would pass unread. The Vale module wraps a
   * formatted value on lines of its own before it checks a save, and so does
   * this: columns stay the same and every line moves down by one, which
   * alertsFor() takes back off.
   */
  function input(text, format) {
    return format === 'html' ? '<html><body>\n' + text + '\n</body></html>\n' : text
  }

  function alertsFor(result, format) {
    var parsed = JSON.parse(result || '{}')
    var keys = Object.keys(parsed)
    var alerts = keys.length ? parsed[keys[0]] : []
    if (format !== 'html') return alerts
    return alerts.map(function (alert) {
      return Object.assign({}, alert, { Line: alert.Line - 1 })
    })
  }

  root.ValeSiteEngine = {
    start: start,

    isReady: function () {
      return typeof root.ValeLint === 'function'
    },

    /** Put the styles zip at a path, such as "/styles". */
    addPackage: function (prefix, zip) {
      unwrap(root.ValeAddPackage(prefix, zip instanceof Uint8Array ? zip : new Uint8Array(zip)))
    },

    resetFS: function () {
      unwrap(root.ValeResetFS())
    },

    /**
     * Lint a field's text.
     *
     * @param {string} text
     * @param {string} format
     *   "html" for formatted text, "txt" for plain text, as the module uses.
     * @param {string} ini
     *   The whole configuration.
     */
    lint: function (text, format, ini) {
      var result = unwrap(root.ValeLint(input(text, format), format, ini)).result
      return alertsFor(result, format)
    },
  }
})(typeof self !== 'undefined' ? self : globalThis)
