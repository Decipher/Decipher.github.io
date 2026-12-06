// The Vale plugin: a failure to start is believed for a while, then retried.
//
// A file that did not arrive once used to switch checking off until the page
// was reloaded. The plugin is loaded from its source, with a stand-in for the
// Web Worker, so what is tested is what the site ships.

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { test as nodeTest } from 'node:test'
import { fileURLToPath } from 'node:url'

const source = readFileSync(
  path.join(
    path.dirname(fileURLToPath(import.meta.url)),
    '..',
    '..',
    'nuxt',
    'plugins',
    'vale.client.js'
  ),
  'utf8'
)
const plugin = await import(`data:text/javascript,${encodeURIComponent(source)}`)

/** Every worker started, and what each one does when asked to load. */
let workers
let startsFail

class FakeWorker {
  constructor(url) {
    this.url = url
    this.terminated = false
    this.loaded = false
    workers.push(this)
  }

  postMessage(message) {
    // Answers arrive later, the way a real worker's do.
    queueMicrotask(() => {
      if (this.terminated) return
      if (message.type === 'init') return
      if (!this.loaded && startsFail > 0) {
        startsFail--
        this.onmessage({ data: { type: 'failed', id: null, message: 'vale.wasm: HTTP 503' } })
        return
      }
      this.loaded = true
      this.onmessage({
        data: { type: 'alerts', id: message.id, alerts: [{ Check: 'Vale.Spelling' }] },
      })
    })
  }

  terminate() {
    this.terminated = true
  }
}

let now
const realNow = Date.now

/**
 * A test with a clock and a stand-in Worker, put back afterwards. Node 16's
 * runner has no beforeEach, so each test sets them up through this.
 */
function test(name, fn) {
  return nodeTest(name, async () => {
    workers = []
    startsFail = 0
    now = 1000000
    Date.now = () => now
    globalThis.Worker = FakeWorker
    try {
      await fn()
    } finally {
      Date.now = realNow
      delete globalThis.Worker
    }
  })
}

/** The plugin as the site sets it up, with a backend that can be switched. */
function vale() {
  let injected
  const app = {
    router: { options: { base: '/' } },
    $druxtIce: { state: { status: 'disconnected' } },
  }
  plugin.default({ app, $config: { vale: { version: '3.29.0' } } }, (name, value) => {
    injected = value
  })
  return { vale: injected, app }
}

test('a failure to start is reported to every check waiting on it', async () => {
  startsFail = 1
  const { vale: v } = vale()
  await assert.rejects(v.check('Text', 'txt', 'en'), /HTTP 503/)
})

test('for a while after a failure, checks are refused without asking again', async () => {
  startsFail = 1
  const { vale: v } = vale()
  await assert.rejects(v.check('Text', 'txt', 'en'), /HTTP 503/)

  now += plugin.RETRY_AFTER_MS - 1
  await assert.rejects(v.check('Text', 'txt', 'en'), /HTTP 503/)
  assert.equal(workers.length, 1)
})

test('after a while, a failure is tried again and can succeed', async () => {
  startsFail = 1
  const { vale: v } = vale()
  await assert.rejects(v.check('Text', 'txt', 'en'), /HTTP 503/)

  now += plugin.RETRY_AFTER_MS
  const alerts = await v.check('Text', 'txt', 'en')
  assert.deepEqual(alerts, [{ Check: 'Vale.Spelling' }])
  // The same worker: it loads again by itself rather than being replaced.
  assert.equal(workers.length, 1)
})

test('a different backend is a different start, tried straight away', async () => {
  startsFail = 1
  const { vale: v, app } = vale()
  await assert.rejects(v.check('Text', 'txt', 'en'), /HTTP 503/)

  app.$druxtIce = {
    state: { status: 'connected', url: 'http://backend.test' },
    auth: { token: 't' },
  }
  const alerts = await v.check('Text', 'txt', 'en')
  assert.deepEqual(alerts, [{ Check: 'Vale.Spelling' }])
  assert.equal(workers.length, 2)
  assert.equal(workers[0].terminated, true)
})

test('a worker that breaks is replaced on the next try', async () => {
  const { vale: v } = vale()
  const pending = v.check('Text', 'txt', 'en')
  workers[0].terminated = true
  workers[0].onerror({ message: 'Script error.' })
  await assert.rejects(pending, /Script error/)

  now += plugin.RETRY_AFTER_MS
  const alerts = await v.check('Text', 'txt', 'en')
  assert.deepEqual(alerts, [{ Check: 'Vale.Spelling' }])
  assert.equal(workers.length, 2)
})
