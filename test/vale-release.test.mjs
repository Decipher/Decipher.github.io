/**
 * One Vale release for the save, the README and the browser.
 *
 * vale-release.env names it. The install script and both CI files read it,
 * and mise.toml repeats it because mise cannot read a file. A version written
 * anywhere else would let the browser and the save check disagree.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const read = (file) => fs.readFileSync(path.join(ROOT, file), 'utf8')

/** Read vale-release.env the way the shell sources it. */
function readRelease(file) {
  const release = {}
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)=(\S*)\s*$/i)
    if (match) release[match[1]] = match[2]
  }
  return release
}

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
