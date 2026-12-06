/**
 * A suggestion from a fork is taken as data, and only if it is one request.
 *
 * The workflow that applies it holds this repository's write token, so this
 * is the line between a stranger's pull request and that token. Each refusal
 * here is a way a pull request could otherwise slip something past it.
 */

import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'

import { changedPaths, copyRequest, requestFolder } from '../scripts/suggestion-files.mjs'

test('one request is accepted', () => {
  assert.equal(
    requestFolder(['requests/edits-1/change.json', 'requests/edits-1/files/f1-red.png']),
    'requests/edits-1'
  )
})

test('anything else is refused', () => {
  const refused = [
    [[], /changes nothing/],
    [['README.md'], /Not part of a change request/],
    [['requests/edits-1/change.json', '.github/workflows/suggestion.yml'], /Not part/],
    [['requests/a/change.json', 'requests/b/change.json'], /More than one/],
    [['requests/edits-1/files/f1.png'], /no change\.json/],
    [['requests/edits-1/change.json', 'requests/edits-1/run.sh'], /Not a file/],
    [['requests/edits-1/change.json', 'requests/edits-1/files/sub/x.png'], /Not a file/],
    [['requests/edits-1/change.json', 'requests/edits-1/files/..png'], /Not a file/],
    [['requests/../change.json'], /Not part/],
    [['requests/a..b/change.json'], /Not a request folder/],
  ]
  for (const [paths, reason] of refused) {
    assert.throws(() => requestFolder(paths), reason, JSON.stringify(paths))
  }
})

/** A repository with a base commit, and a head commit made by `change`. */
function repository(change) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'suggestion-'))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8' }).trim()
  git('init', '-q', '-b', 'main')
  git('config', 'user.email', 'test@example.invalid')
  git('config', 'user.name', 'Test')
  fs.writeFileSync(path.join(dir, 'README.md'), 'base\n')
  git('add', '.')
  git('commit', '-q', '-m', 'base')
  const base = git('rev-parse', 'HEAD')
  git('switch', '-q', '-c', 'fork')
  change(dir, git)
  git('add', '-A')
  git('commit', '-q', '-m', 'head')
  const head = git('rev-parse', 'HEAD')
  git('switch', '-q', 'main')
  return { dir, base, head }
}

function writeRequest(dir) {
  fs.mkdirSync(path.join(dir, 'requests', 'edits-1', 'files'), { recursive: true })
  fs.writeFileSync(path.join(dir, 'requests', 'edits-1', 'change.json'), '{"version":1}\n')
  fs.writeFileSync(path.join(dir, 'requests', 'edits-1', 'files', 'f1-red.png'), 'png')
}

test('the request is copied out of the head without checking it out', () => {
  const { dir, base, head } = repository((d) => writeRequest(d))
  try {
    const folder = requestFolder(changedPaths(base, head, dir))
    assert.equal(folder, 'requests/edits-1')
    // The base branch is what is checked out, and it has no request yet.
    assert.equal(fs.existsSync(path.join(dir, 'requests')), false)
    assert.deepEqual(copyRequest(head, folder, dir).sort(), [
      'requests/edits-1/change.json',
      'requests/edits-1/files/f1-red.png',
    ])
    assert.equal(fs.readFileSync(path.join(dir, folder, 'change.json'), 'utf8'), '{"version":1}\n')
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a pull request that also changes another file is refused', () => {
  const { dir, base, head } = repository((d) => {
    writeRequest(d)
    fs.writeFileSync(path.join(d, 'README.md'), 'changed\n')
  })
  try {
    assert.throws(() => requestFolder(changedPaths(base, head, dir)), /README\.md/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})

test('a symbolic link in a request is refused', () => {
  const { dir, base, head } = repository((d) => {
    writeRequest(d)
    fs.symlinkSync('/etc/passwd', path.join(d, 'requests', 'edits-1', 'files', 'f2-link.png'))
  })
  try {
    const folder = requestFolder(changedPaths(base, head, dir))
    assert.throws(() => copyRequest(head, folder, dir), /Not a plain file/)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
})
