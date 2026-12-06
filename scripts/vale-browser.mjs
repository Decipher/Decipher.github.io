/**
 * Put Vale's browser build, and this site's Vale rules, into the static site.
 *
 * Authors check their text in the browser while they edit, with or without a
 * backend. That needs three things served from the site itself:
 *
 * - the WebAssembly build of the same Vale release Drupal runs, from
 *   vale-release.env, downloaded and checked against its digest;
 * - the configuration the Vale module gives the browser, one per language;
 * - the styles, as the zip the module gives the browser.
 *
 * The configuration and styles come from the Vale module itself, through
 * Drush, so the browser reads exactly what a connected backend would serve.
 * The backend is running here: it is what the site is generated from.
 *
 * Writes nuxt/static/vale/<version>/, which is never committed.
 *
 * Usage:
 *   node scripts/vale-browser.mjs
 */

import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import fs from 'node:fs'
import https from 'node:https'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

/** The browser build to ship: Markdown, HTML and text only, about 6 MB gzipped. */
export const FLAVOUR = 'wasm_min'

/** Where the files go, under the site's static directory. */
export const STATIC_DIR = path.join(ROOT, 'nuxt', 'static', 'vale')

/** Read vale-release.env into an object. */
export function parseRelease(text) {
  const release = {}
  for (const line of String(text).split('\n')) {
    const match = line.match(/^\s*([A-Z0-9_]+)=(\S*)\s*$/i)
    if (match) release[match[1]] = match[2]
  }
  if (!release.VALE_VERSION) throw new Error('vale-release.env has no VALE_VERSION.')
  return release
}

export function readRelease(file = path.join(ROOT, 'vale-release.env')) {
  return parseRelease(fs.readFileSync(file, 'utf8'))
}

/** The release asset for a browser build, and the digest it must have. */
export function wasmAsset(release, flavour = FLAVOUR) {
  const version = release.VALE_VERSION
  const sha256 = release[`VALE_SHA256_${flavour}`]
  if (!sha256) throw new Error(`vale-release.env has no digest for ${flavour}.`)
  const name = `vale_${version}_${flavour}.tar.gz`
  return {
    name,
    url: `https://github.com/vale-cli/vale/releases/download/v${version}/${name}`,
    sha256,
  }
}

/** The module file in an archive: vale.wasm, or vale-min.wasm for the min build. */
export function wasmFileIn(names) {
  return names.find((name) => /(^|\/)vale(-min)?\.wasm$/.test(name)) || null
}

/** How long a download may stall, and how big it may be. */
export const DOWNLOAD_TIMEOUT_MS = 120000
export const DOWNLOAD_MAX_BYTES = 100 * 1024 * 1024

/** GET over HTTPS, following redirects. Node 16 builds the site, so no fetch. */
export function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    const request = https
      .get(url, (response) => {
        const { statusCode, headers } = response
        if (statusCode >= 300 && statusCode < 400 && headers.location && redirects > 0) {
          response.resume()
          resolve(get(new URL(headers.location, url).toString(), redirects - 1))
          return
        }
        if (statusCode !== 200) {
          response.resume()
          reject(new Error(`${url}: HTTP ${statusCode}`))
          return
        }
        const chunks = []
        let size = 0
        response.on('data', (chunk) => {
          size += chunk.length
          if (size > DOWNLOAD_MAX_BYTES) {
            request.destroy(new Error(`${url}: larger than ${DOWNLOAD_MAX_BYTES} bytes`))
            return
          }
          chunks.push(chunk)
        })
        response.on('end', () => resolve(Buffer.concat(chunks)))
        response.on('error', reject)
      })
      .on('error', reject)
    request.setTimeout(DOWNLOAD_TIMEOUT_MS, () => {
      request.destroy(new Error(`${url}: no answer for ${DOWNLOAD_TIMEOUT_MS / 1000} seconds`))
    })
  })
}

/** The SHA-256 of some bytes, as hex. */
export function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

async function download(asset) {
  const bytes = await get(asset.url)
  const actual = sha256(bytes)
  if (actual !== asset.sha256) {
    throw new Error(
      `Digest mismatch for ${asset.name}: expected ${asset.sha256}, got ${actual}. ` +
        'If this is a deliberate version change, update vale-release.env.'
    )
  }
  return bytes
}

/** The module's browser configuration per language, and its styles zip. */
export function rulesFromDrupal({ drupalDir = path.join(ROOT, 'drupal') } = {}) {
  const php = `
    $env = \\Drupal::service('vale.environment');
    $out = ['config' => [], 'styles' => NULL];
    $languages = \\Drupal::languageManager()->getLanguages(\\Drupal\\Core\\Language\\LanguageInterface::STATE_ALL);
    foreach ($languages as $language) {
      $ini = $env->browserConfig($language->getId());
      if ($ini !== NULL) {
        $out['config'][$language->getId()] = $ini;
      }
    }
    $zip = \\Drupal::service('vale.packages')->styles();
    $out['styles'] = $zip === NULL ? NULL : base64_encode($zip);
    // Where the module is, for its own browser scripts, and what its form
    // attachments say about each field it checks, as drupalSettings.vale.
    $out['modulePath'] = DRUPAL_ROOT . '/' . \\Drupal::service('extension.list.module')->getPath('vale');
    $out['moduleVersion'] = \\Drupal::service('extension.list.module')->getExtensionInfo('vale')['version'] ?? NULL;
    $browser = \\Drupal::service('vale.browser');
    $settings = ['fields' => []];
    $fields = \\Drupal::service('entity_field.manager');
    foreach (\\Drupal::entityTypeManager()->getDefinitions() as $type => $definition) {
      if (!$definition->entityClassImplements(\\Drupal\\Core\\Entity\\FieldableEntityInterface::class)) {
        continue;
      }
      foreach (array_keys(\\Drupal::service('entity_type.bundle.info')->getBundleInfo($type)) as $bundle) {
        foreach ($fields->getFieldDefinitions($type, $bundle) as $field) {
          $vale = $browser->attachments($field)['drupalSettings']['vale'];
          $settings['formats'] = $vale['formats'];
          $settings['defaultExtension'] = $vale['defaultExtension'];
          $settings['fields'] += $vale['fields'] ?? [];
        }
      }
    }
    $out['settings'] = $settings;
    echo json_encode($out);
  `
  let output
  try {
    output = execFileSync(
      path.join(drupalDir, 'vendor', 'bin', 'drush'),
      ['-r', path.join(drupalDir, 'web'), 'php:eval', php],
      {
        cwd: drupalDir,
        encoding: 'utf8',
        maxBuffer: 64 * 1024 * 1024,
        stdio: ['ignore', 'pipe', 'pipe'],
      }
    )
  } catch (error) {
    const detail = String(error.stderr || error.message)
      .trim()
      .split('\n')
      .slice(-5)
      .join('\n')
    throw new Error(`Drush could not read the Vale module's settings:\n${detail}`, {
      cause: error,
    })
  }
  const rules = JSON.parse(output.slice(output.indexOf('{')))
  if (!Object.keys(rules.config).length) {
    throw new Error('The Vale module gave no browser configuration. Is the site provisioned?')
  }
  return rules
}

/** Write the files, and say what was written in manifest.json. */
export function writeBrowserFiles({ dir, release, asset, wasm, loader, rules }) {
  fs.rmSync(dir, { recursive: true, force: true })
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, 'vale.wasm'), wasm)
  fs.writeFileSync(path.join(dir, 'wasm_exec.js'), loader)
  for (const [langcode, ini] of Object.entries(rules.config)) {
    fs.writeFileSync(path.join(dir, `config-${langcode}.ini`), ini)
  }
  if (rules.styles) {
    fs.writeFileSync(path.join(dir, 'styles.zip'), Buffer.from(rules.styles, 'base64'))
  }
  fs.writeFileSync(
    path.join(dir, 'settings.json'),
    `${JSON.stringify(rules.settings || {}, null, 2)}\n`
  )
  const copied = rules.modulePath ? copyModuleFiles(rules.modulePath, path.join(dir, 'module')) : []
  const manifest = {
    version: release.VALE_VERSION,
    flavour: FLAVOUR,
    sha256: asset.sha256,
    languages: Object.keys(rules.config).sort(),
    styles: Boolean(rules.styles),
    // The unpacked module's own digest, so a later build can trust the copy
    // already here only if it is still exactly what was downloaded.
    wasmSha256: sha256(wasm),
    loaderSha256: sha256(loader),
    module: { version: rules.moduleVersion || null, files: copied },
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
}

/**
 * The engine and loader already in a directory, when they can be kept.
 *
 * Only when the manifest names the same release asset and both files still
 * have the digests it recorded. A manifest that cannot be read, from a build
 * that was stopped part way, means downloading again, not failing every build
 * until somebody deletes the directory.
 *
 * @returns {{ wasm: Buffer, loader: Buffer } | null}
 */
export function keptEngine(dir, asset) {
  try {
    const previous = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
    if (!previous || previous.sha256 !== asset.sha256) return null
    if (!previous.wasmSha256 || !previous.loaderSha256) return null
    const wasm = fs.readFileSync(path.join(dir, 'vale.wasm'))
    const loader = fs.readFileSync(path.join(dir, 'wasm_exec.js'))
    if (sha256(wasm) !== previous.wasmSha256 || sha256(loader) !== previous.loaderSha256)
      return null
    return { wasm, loader }
  } catch {
    // Missing, unreadable or not JSON: download it again.
    return null
  }
}

/**
 * The Vale module's own browser code, as the site needs it.
 *
 * The editor plugin, its card and text mapping, and the checker with its
 * worker: the same files Drupal serves on its own forms, from the module
 * Composer installed, so the frontend runs exactly that release. They are
 * GPL-2.0-or-later, like the module, and are copied in when the site is built
 * rather than kept in this repository.
 */
export const MODULE_FILES = [
  'js/vale-common.js',
  'js/vale-browser.js',
  'js/vale-worker.js',
  'js/vale-engine.js',
  'js/vale-text.js',
  'js/vale-card.js',
  'js/ckeditor5_plugins/valeFindings.js',
  'css/vale-findings.css',
]

export function copyModuleFiles(modulePath, target) {
  const copied = []
  for (const file of MODULE_FILES) {
    const from = path.join(modulePath, file)
    if (!fs.existsSync(from))
      throw new Error(`The Vale module has no ${file}. Is it 1.1.0 or later?`)
    fs.mkdirSync(path.dirname(path.join(target, file)), { recursive: true })
    fs.copyFileSync(from, path.join(target, file))
    copied.push(file)
  }
  return copied
}

/** Leave only the current version, so an old engine is never served. */
export function removeOtherVersions(staticDir, version) {
  if (!fs.existsSync(staticDir)) return []
  const removed = []
  for (const entry of fs.readdirSync(staticDir)) {
    if (entry !== version) {
      fs.rmSync(path.join(staticDir, entry), { recursive: true, force: true })
      removed.push(entry)
    }
  }
  return removed
}

/**
 * Whether a missing Drupal stops the build, or only leaves Vale out of it.
 *
 * CI and the Pages build always have a provisioned site, so there it is an
 * error. On a laptop the backend can be DDEV, Lando or a remote BASE_URL with
 * no Drush here; the site still builds, without Vale in the browser.
 */
export function mustHaveDrupal(env = process.env) {
  return Boolean(env.CI) || env.VALE_BROWSER_REQUIRED === '1'
}

async function main() {
  const release = readRelease()
  const asset = wasmAsset(release)
  const dir = path.join(STATIC_DIR, release.VALE_VERSION)

  // The rules first: without a site to ask, there is nothing worth downloading.
  let rules
  try {
    rules = rulesFromDrupal()
  } catch (error) {
    if (mustHaveDrupal()) throw error
    console.warn(
      `[vale] Left out of this build, as there is no local Drupal to ask: ${error.message}`
    )
    return
  }

  // The engine is 22 MB, so keep the one already here when it is the same
  // build and its bytes are still the ones that were checked.
  const kept = keptEngine(dir, asset)
  let wasm = kept && kept.wasm
  let loader = kept && kept.loader
  if (!wasm) {
    console.log(`[vale] Downloading ${asset.name}.`)
    const archive = await download(asset)
    const unpack = fs.mkdtempSync(path.join(os.tmpdir(), 'vale-wasm-'))
    try {
      fs.writeFileSync(path.join(unpack, 'archive.tar.gz'), archive)
      const names = execFileSync('tar', ['-tzf', 'archive.tar.gz'], {
        cwd: unpack,
        encoding: 'utf8',
      })
        .split('\n')
        .filter(Boolean)
      const wasmName = wasmFileIn(names)
      if (!wasmName || !names.includes('wasm_exec.js')) {
        throw new Error(`${asset.name} has no WebAssembly module or loader.`)
      }
      execFileSync('tar', ['-xzf', 'archive.tar.gz', wasmName, 'wasm_exec.js'], { cwd: unpack })
      wasm = fs.readFileSync(path.join(unpack, wasmName))
      loader = fs.readFileSync(path.join(unpack, 'wasm_exec.js'))
    } finally {
      fs.rmSync(unpack, { recursive: true, force: true })
    }
  }

  const manifest = writeBrowserFiles({ dir, release, asset, wasm, loader, rules })
  removeOtherVersions(STATIC_DIR, release.VALE_VERSION)
  console.log(
    `[vale] Browser build ${manifest.version} (${manifest.flavour}) with rules for ${manifest.languages.join(', ')}.`
  )
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((error) => {
    console.error(`[vale] ${error.message}`)
    process.exit(1)
  })
}
