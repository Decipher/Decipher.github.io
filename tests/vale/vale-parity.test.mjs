// The browser check and the save check must agree.
//
// The same text goes through Vale's WebAssembly build, the way the site's
// editor sends it, and through the Vale binary, the way the Vale module runs
// it on a save. Both are the release pinned in vale-release.env, and both use
// the site's own rules from drupal/. The findings have to be the same.
//
// It runs on its own, with --test-force-exit: Go's runtime keeps Node alive
// once the engine has started. The other unit tests run without it, so a
// handle one of them leaks still shows.

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'

import { get, readRelease, sha256, wasmAsset, wasmFileIn } from '../../scripts/vale-browser.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..')
const release = readRelease(path.join(ROOT, 'vale-release.env'))
const CACHE = path.join(os.tmpdir(), `deciphered-vale-${release.VALE_VERSION}`)

/** A release archive, downloaded once, checked, and unpacked into the cache. */
async function unpacked(name, url, digest) {
  const dir = path.join(CACHE, digest)
  if (fs.existsSync(path.join(dir, '.done'))) return dir
  fs.mkdirSync(dir, { recursive: true })
  const bytes = await get(url)
  assert.equal(sha256(bytes), digest, `digest of ${name}`)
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

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
  return c >>> 0
})

function crc32(bytes) {
  let c = 0xffffffff
  for (const byte of bytes) c = CRC_TABLE[(c ^ byte) & 0xff] ^ (c >>> 8)
  return (c ^ 0xffffffff) >>> 0
}

/** A zip of files, stored rather than compressed, which is all Vale needs to read. */
function zip(files) {
  const local = []
  const central = []
  let offset = 0
  for (const [name, data] of files) {
    const nameBytes = Buffer.from(name)
    const crc = crc32(data)
    const head = Buffer.alloc(30)
    head.writeUInt32LE(0x04034b50, 0)
    head.writeUInt16LE(20, 4)
    head.writeUInt32LE(crc, 14)
    head.writeUInt32LE(data.length, 18)
    head.writeUInt32LE(data.length, 22)
    head.writeUInt16LE(nameBytes.length, 26)
    local.push(head, nameBytes, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBytes.length, 28)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, nameBytes)
    offset += head.length + nameBytes.length + data.length
  }
  const centralBytes = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBytes.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...local, centralBytes, end])
}

/**
 * The styles as the Vale module zips them for the browser: paths relative to
 * the styles directory, without grammars or models, and only English
 * dictionaries. See ValePackages::styles().
 */
function stylesZip(dir) {
  const kept = styleFiles(dir).filter((file) => {
    if (file.startsWith('config/grammars/') || file.startsWith('config/models/')) return false
    if (file.startsWith('config/dictionaries/')) return path.posix.basename(file).startsWith('en')
    return true
  })
  return zip(kept.map((file) => [file, fs.readFileSync(path.join(dir, file))]))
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

  // The styles go in as the site serves them: one zip, mounted the way the
  // worker mounts it.
  const stylesDir = path.join(ROOT, 'drupal', 'styles')
  engine.resetFS()
  engine.addPackage('/styles', stylesZip(stylesDir))

  const ini = browserIni()
  let found = 0
  const fromZip = []
  for (const [format, text] of FIXTURES) {
    const browser = engine.lint(text, format, ini)
    const save = binaryAlerts(binary, config, text, format)
    assert.deepEqual(key(browser), key(save), `${format}: ${text}`)
    fromZip.push(key(browser))
    found += save.length
  }

  // Where a finding is, not only that both sides agree on it: an offset that
  // was wrong on both would cancel out above.
  const first = engine.lint(FIXTURES[0][1], 'html', ini)
  const line = (word) => (first.find((a) => a.Match.toLowerCase() === word) || {}).Line
  assert.equal(line('very'), 1)
  assert.equal(line('leverage'), 2)

  // The same styles one file at a time give the same answers, so a fault in
  // how the zip is read would show as a difference here.
  engine.resetFS()
  for (const file of styleFiles(stylesDir)) {
    const added = globalThis.ValeAddFile(
      `/styles/${file}`,
      fs.readFileSync(path.join(stylesDir, file), 'utf8')
    )
    assert.ok(!added.error, added.error)
  }
  FIXTURES.forEach(([format, text], i) => {
    assert.deepEqual(
      key(engine.lint(text, format, ini)),
      fromZip[i],
      `file by file, ${format}: ${text}`
    )
  })

  // Agreeing on nothing proves nothing: the fixtures must trip the rules.
  assert.ok(found >= 6, `only ${found} findings across the fixtures`)
})
