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

/** GET over HTTPS, following redirects. Node 16 builds the site, so no fetch. */
function get(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    https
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
        response.on('data', (chunk) => chunks.push(chunk))
        response.on('end', () => resolve(Buffer.concat(chunks)))
        response.on('error', reject)
      })
      .on('error', reject)
  })
}

async function download(asset) {
  const bytes = await get(asset.url)
  const actual = createHash('sha256').update(bytes).digest('hex')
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
    echo json_encode($out);
  `
  const output = execFileSync(
    path.join(drupalDir, 'vendor', 'bin', 'drush'),
    ['-r', path.join(drupalDir, 'web'), 'php:eval', php],
    { cwd: drupalDir, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }
  )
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
  const manifest = {
    version: release.VALE_VERSION,
    flavour: FLAVOUR,
    sha256: asset.sha256,
    languages: Object.keys(rules.config).sort(),
    styles: Boolean(rules.styles),
  }
  fs.writeFileSync(path.join(dir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
  return manifest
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

async function main() {
  const release = readRelease()
  const asset = wasmAsset(release)
  const dir = path.join(STATIC_DIR, release.VALE_VERSION)

  // The engine is 22 MB, so keep the one already here when it is the same build.
  const manifestFile = path.join(dir, 'manifest.json')
  const previous = fs.existsSync(manifestFile)
    ? JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
    : null
  let wasm
  let loader
  if (previous && previous.sha256 === asset.sha256) {
    wasm = fs.readFileSync(path.join(dir, 'vale.wasm'))
    loader = fs.readFileSync(path.join(dir, 'wasm_exec.js'))
  } else {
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

  const rules = rulesFromDrupal()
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
