// The browser check and the save check must agree.
//
// The same text goes through Vale's WebAssembly build, the way the site's
// editor sends it, and through the Vale binary, the way the Vale module runs
// it on a save. Both are the release pinned in vale-release.env, and both use
// the site's own rules from drupal/. The findings have to be the same.

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { readRelease, wasmAsset, wasmFileIn } from '../../scripts/vale-browser.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const release = readRelease(path.join(ROOT, 'vale-release.env'))
const CACHE = path.join(os.tmpdir(), `deciphered-vale-${release.VALE_VERSION}`)

function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
      .get(url, (response) => {
        if (response.statusCode >= 300 && response.statusCode < 400 && redirects > 0) {
          response.resume()
          resolve(get(new URL(response.headers.location, url).toString(), redirects - 1))
          return
        }
        if (response.statusCode !== 200) {
          response.resume()
          reject(new Error(`${url}: HTTP ${response.statusCode}`))
          return
        }
        const chunks = []
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks)))
        response.on('error', reject)
      })
      .on('error', reject)
  })
}

/** A release archive, downloaded once, checked, and unpacked into the cache. */
async function unpacked(name, url, sha256) {
  const dir = path.join(CACHE, sha256)
  if (fs.existsSync(path.join(dir, '.done'))) return dir
  fs.mkdirSync(dir, { recursive: true })
  const bytes = await get(url)
  assert.equal(createHash('sha256').update(bytes).digest('hex'), sha256, `digest of ${name}`)
  fs.writeFileSync(path.join(dir, 'archive.tar.gz'), bytes)
  execFileSync('tar', ['-xzf', 'archive.tar.gz'], { cwd: dir })
  fs.writeFileSync(path.join(dir, '.done'), '')
  return dir
}

function nativeAsset() {
  const os_ = { linux: 'Linux', darwin: 'macOS' }[process.platform]
  const arch = { arm64: ['arm64', 'arm64'], x64: ['64-bit', '64_bit'] }[process.arch]
  if (!os_ || !arch) return null
  const name = `vale_${release.VALE_VERSION}_${os_}_${arch[0]}.tar.gz`
  return {
    name,
    url: `https://github.com/vale-cli/vale/releases/download/v${release.VALE_VERSION}/${name}`,
    sha256: release[`VALE_SHA256_${os_}_${arch[1]}`],
  }
}

/** The site's configuration with its styles at /styles, as the module gives the browser. */
function browserIni() {
  const ini = fs.readFileSync(path.join(ROOT, 'drupal', '.vale.ini'), 'utf8')
  return `StylesPath = /styles\n${ini.replace(/^StylesPath\s*=.*$/m, '')}`
}

/** The same configuration with its styles where they are on disk, for the binary. */
function binaryIni(dir) {
  const ini = fs.readFileSync(path.join(ROOT, 'drupal', '.vale.ini'), 'utf8')
  const file = path.join(dir, 'vale.ini')
  fs.writeFileSync(
    file,
    `StylesPath = ${path.join(ROOT, 'drupal', 'styles')}\n${ini.replace(/^StylesPath\s*=.*$/m, '')}`
  )
  return file
}

function styleFiles(dir, prefix = '') {
  const files = []
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const relative = path.posix.join(prefix, entry.name)
    if (entry.isDirectory()) files.push(...styleFiles(path.join(dir, entry.name), relative))
    else files.push(relative)
  }
  return files
}

/** Run the binary the way the Vale module's ValeRunner does on a save. */
function binaryAlerts(binary, config, text, format) {
  const input = format === 'html' ? `<html><body>\n${text}\n</body></html>\n` : text
  let output
  try {
    output = execFileSync(
      binary,
      [
        '--output=JSON',
        '--minAlertLevel=suggestion',
        `--path=text.${format}`,
        `--config=${config}`,
      ],
      { input, encoding: 'utf8' }
    )
  } catch (error) {
    // Vale exits 1 when it finds an error-level alert; the JSON is still there.
    output = error.stdout
  }
  const parsed = JSON.parse(output || '{}')
  const alerts = Object.values(parsed)[0] || []
  return format === 'html' ? alerts.map((a) => ({ ...a, Line: a.Line - 1 })) : alerts
}

// The level decides whether Drupal refuses the save, and the match is where
// the editor puts the mark, so both have to agree too.
const key = (alerts) =>
  alerts
    .map(
      (a) => `${a.Line}:${a.Span[0]}-${a.Span[1]} ${a.Severity} ${a.Check} ${a.Match} ${a.Message}`
    )
    .sort()

const FIXTURES = [
  [
    'html',
    '<p>We utilize this — very unique thing.</p>\n<p>In order to <em>leverage</em> it, simply delve in.</p>',
  ],
  ['html', 'Some <strong>very</strong> plain text with no block around it.'],
  ['html', '<h2>A heading</h2>\n<ul><li>One item, very short.</li><li>Delve into it.</li></ul>'],
  ['txt', 'A plain title that is very long — and leverages things.'],
  ['txt', 'Nothing to say about this one.'],
]

test('the browser build finds what the save check finds', async (t) => {
  const native = nativeAsset()
  if (!native) {
    t.skip(`no Vale binary for ${process.platform} ${process.arch}`)
    return
  }

  const wasm = wasmAsset(release)
  const wasmDir = await unpacked(wasm.name, wasm.url, wasm.sha256)
  const binDir = await unpacked(native.name, native.url, native.sha256)
  const binary = path.join(binDir, 'vale')
  const config = binaryIni(binDir)

  // The engine is two plain scripts, loaded as a worker loads them.
  await import(path.join(wasmDir, 'wasm_exec.js'))
  await import(path.join(ROOT, 'nuxt', 'static', 'vale-engine.js'))
  const engine = globalThis.ValeSiteEngine
  const names = fs.readdirSync(wasmDir)
  await engine.start(fs.readFileSync(path.join(wasmDir, wasmFileIn(names))))

  const stylesDir = path.join(ROOT, 'drupal', 'styles')
  for (const file of styleFiles(stylesDir)) {
    const added = globalThis.ValeAddFile(
      `/styles/${file}`,
      fs.readFileSync(path.join(stylesDir, file), 'utf8')
    )
    assert.ok(!added.error, added.error)
  }

  const ini = browserIni()
  let found = 0
  for (const [format, text] of FIXTURES) {
    const browser = engine.lint(text, format, ini)
    const save = binaryAlerts(binary, config, text, format)
    assert.deepEqual(key(browser), key(save), `${format}: ${text}`)
    found += save.length
  }
  // Agreeing on nothing proves nothing: the fixtures must trip the rules.
  assert.ok(found >= 6, `only ${found} findings across the fixtures`)
})
