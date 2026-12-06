/**
 * Take a suggested edit out of a pull request from a fork, as data.
 *
 * The suggestion workflow runs with this repository's write token, so nothing
 * from the fork may run: not its scripts, not its workflow, not its packages.
 * It never checks the fork out. This lists what the pull request changed,
 * refuses unless that is one change request and nothing else, and copies the
 * request's files out of git into the working tree of the base branch, whose
 * own applier then reads them.
 *
 * One request is `requests/<folder>/change.json` and, optionally, the pictures
 * under `requests/<folder>/files/`. Every path must be a plain file there.
 *
 * Usage:
 *   node scripts/suggestion-files.mjs <base commit> <head commit>
 *
 * Prints the request folder, such as requests/edits-20261206-0100.
 */

import { execFileSync } from 'node:child_process'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const FOLDER = /^requests\/([A-Za-z0-9][A-Za-z0-9._-]{0,99})\//
const FILE = /^(change\.json|files\/[A-Za-z0-9][A-Za-z0-9._-]{0,199})$/

/**
 * The one request folder these paths make up, or an error saying why not.
 *
 * @param {string[]} paths
 *   Every path the pull request changed.
 *
 * @return {string}
 *   The folder, such as "requests/edits-1".
 */
export function requestFolder(paths) {
  if (!paths.length) throw new Error('The pull request changes nothing.')
  let folder = null
  for (const file of paths) {
    const match = file.match(FOLDER)
    if (!match) throw new Error(`Not part of a change request: ${file}`)
    const name = match[1]
    if (name.includes('..')) throw new Error(`Not a request folder name: ${name}`)
    if (folder !== null && folder !== name) {
      throw new Error(`More than one change request: ${folder} and ${name}`)
    }
    folder = name
    const rest = file.slice(match[0].length)
    if (!FILE.test(rest) || rest.includes('..')) {
      throw new Error(`Not a file a change request holds: ${file}`)
    }
  }
  if (!paths.includes(`requests/${folder}/change.json`)) {
    throw new Error(`requests/${folder} has no change.json.`)
  }
  return `requests/${folder}`
}

const git = (args, options = {}) => execFileSync('git', args, { encoding: 'utf8', ...options })

/** Every path changed between the merge base and the head, renames as two. */
export function changedPaths(base, head, cwd) {
  return git(['diff', '--name-only', '--no-renames', `${base}...${head}`], { cwd })
    .split('\n')
    .filter(Boolean)
}

/**
 * Write the request's files from the head commit into the working tree.
 *
 * Only regular files: a symbolic link or a submodule in a request is refused,
 * since either could point the applier somewhere else.
 */
export function copyRequest(head, folder, cwd) {
  const listing = git(['ls-tree', '-r', '-z', head, '--', `${folder}/`], { cwd })
    .split('\0')
    .filter(Boolean)
  if (!listing.length) throw new Error(`${folder} is not in the pull request's head.`)
  const written = []
  for (const entry of listing) {
    const [meta, file] = entry.split('\t')
    const [mode, type, object] = meta.split(' ')
    if (type !== 'blob' || (mode !== '100644' && mode !== '100755')) {
      throw new Error(`Not a plain file: ${file}`)
    }
    requestFolder([`${folder}/change.json`, file])
    const target = path.join(cwd, file)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, execFileSync('git', ['cat-file', 'blob', object], { cwd }))
    written.push(file)
  }
  return written
}

function main() {
  const [base, head] = process.argv.slice(2)
  if (!base || !head) {
    console.error('Usage: node scripts/suggestion-files.mjs <base commit> <head commit>')
    process.exit(2)
  }
  const cwd = process.cwd()
  const folder = requestFolder(changedPaths(base, head, cwd))
  const written = copyRequest(head, folder, cwd)
  console.error(`[suggestion] ${written.length} file(s) from ${folder}.`)
  console.log(folder)
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (error) {
    console.error(`[suggestion] ${error.message}`)
    process.exit(1)
  }
}
