/**
 * One Vale release for the save, the README and the browser.
 *
 * vale-release.env names it. The install script and both CI files read it,
 * and mise.toml repeats it because mise cannot read a file. A version written
 * anywhere else would let the browser and the save check disagree.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

import {
  keptEngine,
  parseRelease,
  readRelease,
  removeOtherVersions,
  wasmAsset,
  wasmFileIn,
  writeBrowserFiles,
} from '../scripts/vale-browser.mjs'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

test('the release file names a version and every digest', () => {
  const release = readRelease(path.join(ROOT, 'vale-release.env'))
  assert.match(release.VALE_VERSION, /^\d+\.\d+\.\d+$/)
  for (const key of [
    'Linux_64_bit',
    'Linux_arm64',
    'macOS_64_bit',
    'macOS_arm64',
    'wasm',
    'wasm_min',
  ]) {
    assert.match(release[`VALE_SHA256_${key}`] || '', /^[0-9a-f]{64}$/, key)
  }
})

test('mise installs the same Vale', () => {
  const { VALE_VERSION } = readRelease(path.join(ROOT, 'vale-release.env'))
  assert.match(
    read('mise.toml'),
    new RegExp(`^vale = "${VALE_VERSION.replace(/\./g, '\\.')}"$`, 'm')
  )
})

test('nothing else writes a Vale version down', () => {
  for (const file of ['scripts/install-vale.sh', '.gitlab-ci.yml', '.github/workflows/ci.yml']) {
    const text = read(file)
    assert.match(text, /vale-release\.env/, `${file} reads vale-release.env`)
    assert.doesNotMatch(text, /vale_version="\d/, `${file} pins its own version`)
    assert.doesNotMatch(text, /^VERSION="\d/m, `${file} pins its own version`)
  }
})

test('the release file is read the way the shell reads it', () => {
  const release = parseRelease('# a comment\nVALE_VERSION=1.2.3\nVALE_SHA256_wasm_min=abc\n\n')
  assert.deepEqual(release, { VALE_VERSION: '1.2.3', VALE_SHA256_wasm_min: 'abc' })
  assert.throws(() => parseRelease('VALE_SHA256_wasm=abc\n'), /VALE_VERSION/)
})

test('the browser build is the asset of that release', () => {
  const release = { VALE_VERSION: '3.29.0', VALE_SHA256_wasm_min: 'f'.repeat(64) }
  assert.deepEqual(wasmAsset(release), {
    name: 'vale_3.29.0_wasm_min.tar.gz',
    url: 'https://github.com/vale-cli/vale/releases/download/v3.29.0/vale_3.29.0_wasm_min.tar.gz',
    sha256: 'f'.repeat(64),
  })
  assert.throws(() => wasmAsset(release, 'wasm'), /no digest for wasm/)
})

test('the module is found under either name the archives use', () => {
  assert.equal(wasmFileIn(['wasm_exec.js', 'vale.wasm']), 'vale.wasm')
  assert.equal(wasmFileIn(['wasm_exec.js', 'vale-min.wasm']), 'vale-min.wasm')
  assert.equal(wasmFileIn(['wasm_exec.js']), null)
})

test('the files are written under the version, and older versions go', () => {
  const staticDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vale-static-'))
  try {
    fs.mkdirSync(path.join(staticDir, '3.17.1'))
    fs.writeFileSync(path.join(staticDir, '3.17.1', 'vale.wasm'), 'old')
    const dir = path.join(staticDir, '3.29.0')
    const manifest = writeBrowserFiles({
      dir,
      release: { VALE_VERSION: '3.29.0' },
      asset: { sha256: 'a'.repeat(64) },
      wasm: Buffer.from('wasm'),
      loader: Buffer.from('loader'),
      rules: {
        config: { und: 'StylesPath = /styles\n', en: 'StylesPath = /styles\n' },
        styles: Buffer.from('zip').toString('base64'),
      },
    })
    assert.deepEqual(manifest.languages, ['en', 'und'])
    assert.equal(fs.readFileSync(path.join(dir, 'styles.zip'), 'utf8'), 'zip')
    assert.equal(fs.readFileSync(path.join(dir, 'config-en.ini'), 'utf8'), 'StylesPath = /styles\n')
    assert.deepEqual(removeOtherVersions(staticDir, '3.29.0'), ['3.17.1'])
    assert.deepEqual(fs.readdirSync(staticDir), ['3.29.0'])
  } finally {
    fs.rmSync(staticDir, { recursive: true, force: true })
  }
})

test('only CI insists on a local Drupal for the browser build', async () => {
  const { mustHaveDrupal } = await import('../scripts/vale-browser.mjs')
  assert.equal(mustHaveDrupal({ CI: 'true' }), true)
  assert.equal(mustHaveDrupal({ VALE_BROWSER_REQUIRED: '1' }), true)
  assert.equal(mustHaveDrupal({}), false)
})

test('an engine already built is kept only while its files are what was recorded', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vale-kept-'))
  const asset = { sha256: 'a'.repeat(64) }
  const write = () =>
    writeBrowserFiles({
      dir,
      release: { VALE_VERSION: '3.29.0' },
      asset,
      wasm: Buffer.from('wasm'),
      loader: Buffer.from('loader'),
      rules: { config: { und: 'StylesPath = /styles\n' }, styles: null },
    })
  try {
    write()
    assert.equal(keptEngine(dir, asset).loader.toString(), 'loader')

    // Another release asset.
    assert.equal(keptEngine(dir, { sha256: 'b'.repeat(64) }), null)

    // A loader that changed since.
    fs.writeFileSync(path.join(dir, 'wasm_exec.js'), 'tampered')
    assert.equal(keptEngine(dir, asset), null)

    // A manifest cut short by a stopped build: download again, do not throw.
    write()
    fs.writeFileSync(path.join(dir, 'manifest.json'), '{"version": "3.2')
    assert.equal(keptEngine(dir, asset), null)

    // A manifest from before the loader was recorded.
    write()
    const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    delete manifest.loaderSha256
    fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest))
    assert.equal(keptEngine(dir, asset), null)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
