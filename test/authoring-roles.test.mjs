/**
 * Every role an author can sign in as can actually sign in.
 *
 * An authoring OAuth scope names a role, and a token can do no more than that
 * role allows. Two of the role's permissions are needed before anything else:
 * `grant simple_oauth codes`, or Drupal refuses the sign-in at its consent page,
 * and `access druxt resources`, which the Druxt authentication guide asks of
 * any role a frontend signs in as. The content editor role had neither, so only
 * the administrator could write from the frontend, and nothing said so.
 *
 * Read from the committed configuration, so no Drupal is needed.
 */

import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { test } from 'node:test'
import { fileURLToPath } from 'node:url'

const CONFIG = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'drupal', 'config')
const NEEDED = ['grant simple_oauth codes', 'access druxt resources']

/** The roles the authoring scopes grant, from `granularity_configuration.role`. */
function scopedRoles() {
  const roles = []
  for (const name of fs.readdirSync(CONFIG)) {
    if (!/^simple_oauth\.oauth2_scope\.authoring.*\.yml$/.test(name)) continue
    const text = fs.readFileSync(path.join(CONFIG, name), 'utf8')
    if (!/^granularity_id: role$/m.test(text)) continue
    const role = text.match(/^ {2}role: (\S+)$/m)
    if (role) roles.push(role[1])
  }
  return roles
}

/** A role's permissions, from the list under `permissions:`. */
function permissions(role) {
  const text = fs.readFileSync(path.join(CONFIG, `user.role.${role}.yml`), 'utf8')
  if (/^is_admin: true$/m.test(text)) return null
  const block = text.split(/^permissions:\s*$/m)[1] || ''
  const found = []
  for (const line of block.split('\n')) {
    const match = line.match(/^ {2}- '?(.+?)'?$/)
    if (match) found.push(match[1])
    else if (line.trim() && !line.startsWith(' ')) break
  }
  return found
}

test('the authoring scopes name roles', () => {
  assert.ok(scopedRoles().includes('content_editor'), 'the editor scope names content_editor')
})

test('every role an author signs in as may sign in', () => {
  for (const role of scopedRoles()) {
    const held = permissions(role)
    // An administrator role holds every permission without listing any.
    if (held === null) continue
    for (const permission of NEEDED) {
      assert.ok(held.includes(permission), `${role} needs "${permission}"`)
    }
  }
})
