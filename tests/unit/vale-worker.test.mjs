// The Vale worker: a load or a configuration that failed is tried again.
//
// The worker is a classic script, so it runs here in a context of its own with
// stand-ins for fetch, importScripts and the engine. What is tested is the
// file the site serves.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'
import vm from 'node:vm'

const script = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'nuxt',
    'static',
    'vale-worker.js'
  ),
  'utf8'
)

/**
 * A worker, with files that can be made to fail a set number of times.
 *
 * Returns a function that sends a lint and resolves to the answer for it.
 */
function startWorker(failures = {}) {
  const sent = []
  const requested = []
  const self = {
    postMessage(message) {
      sent.push(message)
    },
  }
  const engine = {
    start: async () => {},
    addPackage: () => {},
    lint: (text, format, ini) => [{ Check: 'Vale.Spelling', Match: text, ini }],
  }
  const context = vm.createContext({
    self,
    importScripts: () => {
      context.ValeSiteEngine = engine
    },
    fetch: async (url) => {
      const file = url.split('/').pop()
      requested.push(file)
      if (failures[file] > 0) {
        failures[file]--
        return { ok: false, status: 503 }
      }
      return {
        ok: true,
        status: 200,
        text: async () => `ini for ${file}`,
        arrayBuffer: async () => new ArrayBuffer(1),
      }
    },
    Error,
    Promise,
    String,
    JSON,
  })
  vm.runInContext(script, context)

  self.onmessage({
    data: { type: 'init', base: '/vale/3.29.0/', engine: '/vale-engine.js', version: '3.29.0' },
  })

  let id = 0
  async function lint(text, langcode = 'en') {
    const mine = ++id
    await self.onmessage({ data: { type: 'lint', id: mine, text, format: 'txt', langcode } })
    return sent.find((message) => message.id === mine)
  }
  return { lint, sent, requested }
}

test('a load that failed is tried again by the next check', async () => {
  const { lint, requested } = startWorker({ 'styles.zip': 1 })

  const first = await lint('Text')
  assert.equal(first.type, 'failed')
  assert.match(first.message, /styles\.zip: HTTP 503/)

  const second = await lint('Text')
  assert.equal(second.type, 'alerts')
  assert.equal(requested.filter((file) => file === 'styles.zip').length, 2)
})

test('a configuration that failed is asked for again', async () => {
  // Both the language's own and the undetermined language's, so the first
  // check has no configuration at all.
  const { lint, requested } = startWorker({ 'config-en.ini': 1, 'config-und.ini': 1 })

  const first = await lint('Text')
  assert.equal(first.type, 'failed')

  const second = await lint('Text')
  assert.equal(second.type, 'alerts')
  assert.equal(second.alerts[0].ini, 'ini for config-en.ini')
  assert.equal(requested.filter((file) => file === 'config-en.ini').length, 2)
})

test('a configuration that arrived is not asked for again', async () => {
  const { lint, requested } = startWorker()
  await lint('One')
  await lint('Two')
  assert.equal(requested.filter((file) => file === 'config-en.ini').length, 1)
})
