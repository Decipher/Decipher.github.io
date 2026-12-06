// The edit form itself: the widgets it renders, and what staging produces.
//
// The cart spec dispatches into the store the way the form is meant to. That
// left the form's own path untested, and it was broken in two ways at once: the
// buttons that stage were never rendered, and the diff behind them compared the
// entity against itself and always found nothing. Both looked fine from the
// store's side.
//
// A backend is stubbed here rather than required. Rendering a form needs the
// site's field configuration, which is not readable anonymously, so a test that
// waited for a real Drupal would only ever be skipped in CI.

import { readFileSync } from 'node:fs'
import path from 'node:path'

import { expect, test } from '@playwright/test'

import { appReady } from './isolate.js'

const BACKEND = 'http://backend.test'

const FIXTURES = path.join(__dirname, '..', 'fixtures', 'jsonapi')

const fixture = (name) => JSON.parse(readFileSync(path.join(FIXTURES, `${name}.json`), 'utf8'))

// Which fixture answers which collection. Matched on the path alone: Druxt and
// the widgets both add filters, and the filter is not what is being tested.
const COLLECTIONS = [
  ['/jsonapi/entity_form_display/entity_form_display', 'entity_form_display'],
  ['/jsonapi/field_config/field_config', 'field_config'],
  ['/jsonapi/field_storage_config/field_storage_config', 'field_storage_config'],
  ['/jsonapi/taxonomy_term/tags', 'taxonomy_term_tags'],
  ['/jsonapi/user/user', 'user_user'],
  ['/jsonapi/editor/editor', 'editor'],
  ['/jsonapi/node/article', 'node_article'],
  // The site renders Drupal's regions, and the account menu in them carries the
  // control that turns editing on. A stub with no blocks renders no regions, so
  // the page under test had no way into edit mode at all.
  ['/jsonapi/block/block', 'block_block'],
]

const ARTICLE = '34156cc1-48f9-4ee9-acd7-e3970ca00554'

/** A 4x4 red PNG, small enough to keep in the test and real enough to upload. */
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAQAAAAECAYAAACp8Z5+AAAAFklEQVR42mP8z8BQz0AEYBxVSF+FAP5FDvcfRYWgAAAAAElFTkSuQmCC',
  'base64'
)

/**
 * Stand a JSON:API backend up in the browser.
 *
 * Returns the writes it received, so a test can assert that staging sent
 * nothing and that committing sent exactly one thing.
 */
async function stubBackend(page, { answerWrite, answerUpload } = {}) {
  const writes = []

  await page.route(`${BACKEND}/**`, async (route, request) => {
    const url = new URL(request.url())
    const headers = {
      'content-type': 'application/vnd.api+json',
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'authorization,content-type',
      'access-control-allow-methods': 'GET,POST,PATCH,DELETE,OPTIONS',
    }

    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers })

    // Who the token belongs to. nuxt/auth asks on every page load, and a
    // token with no account behind it is not a sign-in.
    if (url.pathname === '/oauth/userinfo') {
      return route.fulfill({
        status: 200,
        headers: { ...headers, 'content-type': 'application/json' },
        body: JSON.stringify({ sub: '1', name: 'admin' }),
      })
    }

    // A file upload is not a JSON:API document: it is raw bytes at the field's
    // own route, with the filename in a header.
    if (request.method() === 'POST' && url.pathname.endsWith('/field_image')) {
      writes.push({
        method: 'POST',
        url: request.url(),
        contentType: request.headers()['content-type'],
        disposition: request.headers()['content-disposition'],
        authorization: request.headers().authorization || null,
        bytes: (request.postDataBuffer() || Buffer.alloc(0)).length,
      })
      // A test can refuse the upload, the way Drupal does when the sign-in
      // has lapsed or does not reach file uploads.
      if (answerUpload) {
        const answer = answerUpload(request)
        return route.fulfill({ status: answer.status, headers, body: JSON.stringify(answer.body) })
      }
      return route.fulfill({
        status: 201,
        headers,
        body: JSON.stringify({
          data: {
            type: 'file--file',
            id: 'uploaded-file-id',
            attributes: {
              filename: 'red.png',
              uri: { url: '/sites/default/files/red.png' },
            },
          },
        }),
      })
    }

    if (request.method() !== 'GET') {
      writes.push({ method: request.method(), url: request.url(), body: request.postDataJSON() })
      // A test can say what the backend makes of a write: refused, or accepted
      // with something to add. By default it is accepted and says nothing.
      const answer = (answerWrite && answerWrite(request)) || {
        status: 200,
        body: { data: { type: 'node--article', id: ARTICLE, attributes: {} } },
      }
      return route.fulfill({ status: answer.status, headers, body: JSON.stringify(answer.body) })
    }

    // An individual resource, by uuid.
    const individual = url.pathname.match(/^\/jsonapi\/node\/article\/([0-9a-f-]{36})$/)
    if (individual) {
      const node = fixture('node_article').data.find((item) => item.id === individual[1])
      return route.fulfill({ status: 200, headers, body: JSON.stringify({ data: node }) })
    }

    const match = COLLECTIONS.find(([path]) => url.pathname === path)
    if (match) {
      const body = fixture(match[1])
      // The autocomplete filters server side, so the stub has to as well, or
      // every query would "match" everything and prove nothing.
      const query = url.searchParams.get('filter[q][condition][value]')
      if (query && Array.isArray(body.data)) {
        const field = url.searchParams.get('filter[q][condition][path]')
        body.data = body.data.filter((item) =>
          String((item.attributes || {})[field] || '')
            .toLowerCase()
            .includes(query.toLowerCase())
        )
      }
      return route.fulfill({ status: 200, headers, body: JSON.stringify(body) })
    }

    if (url.pathname === '/jsonapi' || url.pathname === '/jsonapi/') {
      return route.fulfill({ status: 200, headers, body: JSON.stringify(fixture('index')) })
    }

    return route.fulfill({ status: 200, headers, body: JSON.stringify({ data: [] }) })
  })

  return writes
}

/**
 * Connect to the stub backend and sign in, the way nuxt/auth keeps a sign-in:
 * the strategy and its token in its cookie, under its own keys. The account
 * comes from the stubbed userinfo route.
 */
async function connectAndSignIn(page) {
  await page.evaluate((backend) => {
    localStorage.setItem('authoring.backend', JSON.stringify({ url: backend, clientId: null }))
    document.cookie = 'auth.strategy=drupal-authorization_code; path=/'
    document.cookie = `auth._token.drupal-authorization_code=${encodeURIComponent('Bearer stub-token')}; path=/`
  }, BACKEND)
}

/** Connect, sign in, turn on edit mode and open the first article's form. */
async function openForm(page) {
  await page.goto('/')
  await appReady(page)
  await connectAndSignIn(page)

  await page.goto('/authoring', { waitUntil: 'networkidle' })
  await appReady(page)
  await page.getByTestId('authoring-edit-toggle').click()
  await page.getByTestId(`edit-node--article-${ARTICLE}`).click()
  await expect(page.getByTestId('authoring-stage')).toBeVisible()
}

test.describe('the edit form', () => {
  test('every field gets the widget Drupal configured for it', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)
    await page.getByTestId('authoring-advanced').click()

    // Reference fields are searched, not typed into: tags and the author.
    await expect(page.getByTestId('reference-input')).toHaveCount(2)
    // The URL alias is one field, not the whole path object.
    await expect(page.getByTestId('field-path')).toHaveCount(1)
    // A timestamp is a moment, not a string to be typed.
    await expect(page.getByTestId('field-date')).toHaveCount(1)
    await expect(page.getByTestId('field-input').first()).toBeVisible()
    // Nothing falls through to the untyped default any more.
    await expect(page.getByTestId('field-textarea')).toHaveCount(0)
  })

  test('the settings around the content are out of the way', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    // Writing something should not mean scrolling past the publishing flags
    // to reach the body. Drupal puts these in a sidebar for the same reason.
    await expect(page.getByTestId('field-path')).toBeHidden()
    await expect(page.getByTestId('field-date')).toBeHidden()
    // What the author is actually writing stays in front of them.
    await expect(page.getByTestId('field-input').first()).toBeVisible()

    await page.getByTestId('authoring-advanced').click()
    await expect(page.getByTestId('field-path')).toBeVisible()
  })

  test('a tag that does not exist yet can be made from the field', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    // Drupal's tags widget creates a term for anything typed that does not
    // match, which is why tagging feels like typing rather than picking.
    const tags = page.getByTestId('reference-input').first()
    await tags.fill('Sourdough')
    await expect(page.getByTestId('reference-create')).toContainText('Sourdough')
    await page.getByTestId('reference-create').click()

    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'])
    const term = staged.find((r) => r.type === 'taxonomy_term--tags')
    // Staged, not created: nothing reaches the site until the cart is sent.
    expect(term.attributes.name).toBe('Sourdough')
  })

  test('one character is told to keep typing, not left silent', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    // A search box that answers nothing looks broken, and the reason it
    // answered nothing is not guessable.
    await page.getByTestId('reference-input').first().fill('b')
    await expect(page.getByTestId('reference-status').first()).toContainText('Keep typing')
  })

  test('the form offers to stage, and never to save', async ({ page }) => {
    const writes = await stubBackend(page)
    await openForm(page)

    // Druxt's own submit writes straight to the backend, which would bypass
    // the cart entirely. It has to be gone, not merely ignored.
    await expect(page.getByRole('button', { name: 'Submit' })).toHaveCount(0)
    await expect(page.getByTestId('authoring-stage')).toBeVisible()

    await page.getByTestId('field-input').first().fill('An edited title')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')
    expect(writes).toEqual([])
  })

  test('an edited field reaches the cart', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    await page.getByTestId('field-input').first().fill('An edited title')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')

    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'][0])
    expect(staged.attributes.title).toBe('An edited title')
    // Only what changed: the rest of the entity is not the author's to send.
    expect(Object.keys(staged.attributes)).toEqual(['title'])
  })

  test('a URL alias is staged with its record intact', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    // The alias is a setting, not the content, so it lives behind Advanced.
    await page.getByTestId('authoring-advanced').click()
    await page.getByTestId('field-path').fill('no-leading-slash')
    await page.getByTestId('field-path').blur()
    // Drupal rejects an alias without one, which is a round trip to find out.
    await expect(page.getByTestId('field-path')).toHaveValue('/no-leading-slash')

    await page.getByTestId('authoring-stage').click()
    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'][0])
    expect(staged.attributes.path.alias).toBe('/no-leading-slash')
    // pid identifies the alias record; rebuilding the value would drop it.
    expect(staged.attributes.path).toHaveProperty('langcode', 'en')
  })

  test('a reference is chosen from the backend and staged as a relationship', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    const tags = page.getByTestId('reference-input').first()
    await tags.fill('bre')
    await expect(page.getByTestId('reference-option')).toContainText('Bread')
    await page.getByTestId('reference-option').first().click()
    // Scoped to the tags field: the author field has a chip of its own.
    await expect(page.getByTestId('reference-selected').filter({ hasText: 'Bread' })).toHaveCount(1)

    await page.getByTestId('authoring-stage').click()
    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'][0])
    // A relationship, not an attribute, and carrying nothing but type and id.
    expect(staged.relationships.field_tags.data).toEqual([
      { type: 'taxonomy_term--tags', id: 'cf97bdbd-f6fa-4a2b-96b9-e8c1b3404c2f' },
    ])
  })

  test('an existing reference is shown by name, not by uuid', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    // The author relationship holds a uuid and nothing readable, so the label
    // has to be fetched. Asking someone to recognise a uuid is not a widget.
    await expect(page.getByTestId('reference-selected').filter({ hasText: 'admin' })).toHaveCount(1)
  })

  test('what is typed reaches the page on the keystroke, not after it', async ({ page }) => {
    // The form and the rendering of what it edits are two components with no
    // relationship, joined only by the cart. That join used to be a watcher on
    // `$refs.form.model`, which never fired: `$refs` is not reactive, so its
    // first evaluation ran before Druxt had built the form and registered a
    // dependency on nothing at all. What was typed reached the page whenever
    // something else happened to provoke a re-render, which read as lag.
    await stubBackend(page)
    await page.goto('/')
    await appReady(page)
    await connectAndSignIn(page)
    await page.goto('/authoring', { waitUntil: 'networkidle' })
    await appReady(page)
    await page.getByTestId('authoring-edit-toggle').click()

    await page.evaluate(() => window.$nuxt.$store.dispatch('druxtIce/setDrawerOpen', true))
    await page.getByTestId('cart-tab-add').click()
    await page.getByTestId('authoring-add-type').selectOption('node--article')
    await page.getByTestId('authoring-add').click()

    // The new article renders on the page while its form is in the drawer, so
    // both halves are on screen at once. That is the arrangement this is about.
    const rendered = page.getByTestId('authoring-new-item')
    await expect(rendered).toBeVisible()

    const field = page.getByTestId('field-input').first()
    await field.click()

    // Asserted without retrying, and after a single paint. `toContainText`
    // would poll for five seconds and pass just as happily on the old
    // behaviour, which is the thing being tested.
    const paint = () =>
      page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))

    for (const [typed, expected] of [
      ['L', 'L'],
      ['i', 'Li'],
      ['v', 'Liv'],
      ['e', 'Live'],
    ]) {
      await field.type(typed, { delay: 0 })
      await paint()
      expect(await rendered.innerText()).toContain(expected)
    }
  })

  test('discarding a change puts the form it is open in back', async ({ page }) => {
    // The form kept showing the discarded text, and the next keystroke wrote it
    // straight back as a new draft: the discard undid itself and nothing said
    // so. No confirmation to dismiss either, because every keystroke is already
    // in the cart, so there is nothing here that discarding would lose which
    // discarding was not meant to lose.
    await stubBackend(page)
    await openForm(page)

    const field = page.getByTestId('field-input').first()
    const original = await field.inputValue()
    await field.fill('Discarded before it was sent')
    // Asserted on the cart, not on the badge: the badge is drawn on the
    // rendered entity, and the open form is standing where that was.
    await expect
      .poll(() =>
        page.evaluate(() => Object.keys(window.$nuxt.$store.state.druxtIce.drafts).length)
      )
      .toBe(1)

    await page.evaluate(
      (id) => window.$nuxt.$store.dispatch('druxtIce/discardOne', { type: 'node--article', id }),
      ARTICLE
    )

    await expect(field).toHaveValue(original)

    // The part that mattered. Without the revert the form still held the
    // discarded text, so the next keystroke wrote it back as a fresh draft and
    // the discard quietly undid itself. Typing here has to produce a change
    // measured against the backend's value, not against the thrown-away one.
    //
    // Worth knowing: this passes against the stub either way. The failure needs
    // a real backend, where the entity is rendered through a view and nothing
    // remounts the form when the cart empties; on this page it is remounted and
    // reverts by accident. So this guards the behaviour rather than catching
    // that regression, and the regression was verified by hand against a live
    // Drupal.
    await field.fill(`${original} again`)
    await expect
      .poll(() =>
        page.evaluate(() => {
          const drafts = Object.values(window.$nuxt.$store.state.druxtIce.drafts)
          return (drafts[0] || {}).attributes?.title ?? null
        })
      )
      .toBe(`${original} again`)
  })

  test('an edit that was never staged is kept, not reverted', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    await page.getByTestId('field-input').first().fill('Typed but not staged')
    // "Done" is not "discard". Reverting an afternoon's work is the worst
    // available reading of that word.
    await page.getByTestId('authoring-editable-close').click()

    await expect(page.getByTestId('unstaged-badge')).toBeVisible()
    // Kept, but not counted: the drawer must not claim work it will not send.
    expect(await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/count'])).toBe(0)

    // And reopening puts it back in front of the author.
    await page.getByTestId(`edit-node--article-${ARTICLE}`).click()
    await expect(page.getByTestId('field-input').first()).toHaveValue('Typed but not staged')
  })

  test('staging an unstaged edit turns it into a staged one', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)
    await page.getByTestId('field-input').first().fill('First typed, then staged')
    await page.getByTestId('authoring-editable-close').click()
    await expect(page.getByTestId('unstaged-badge')).toBeVisible()

    await page.getByTestId(`edit-node--article-${ARTICLE}`).click()
    await page.getByTestId('authoring-stage').click()
    await page.getByTestId('authoring-editable-close').click()

    // One state at a time: it is either going to be sent, or it is not.
    await expect(page.getByTestId('staged-badge')).toBeVisible()
    await expect(page.getByTestId('unstaged-badge')).toHaveCount(0)
  })

  test('a tag taken out again leaves nothing behind', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    const tags = page.getByTestId('reference-input').first()
    await tags.fill('Sourdough')
    await page.getByTestId('reference-create').click()
    await expect(
      page.getByTestId('reference-selected').filter({ hasText: 'Sourdough' })
    ).toHaveCount(1)

    // Changing your mind should not leave a term in the vocabulary, nor a
    // change in the drawer that the author cannot see the point of.
    await page
      .getByTestId('reference-selected')
      .filter({ hasText: 'Sourdough' })
      .getByTestId('reference-remove')
      .click()
    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'])
    expect(staged.filter((r) => r.type === 'taxonomy_term--tags')).toHaveLength(0)
  })

  test('the same tag added twice is one tag', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    const tags = page.getByTestId('reference-input').first()
    for (const _ of [1, 2]) {
      await tags.fill('Sourdough')
      await page.getByTestId('reference-create').click()
      await page
        .getByTestId('reference-selected')
        .filter({ hasText: 'Sourdough' })
        .getByTestId('reference-remove')
        .click()
    }
    await tags.fill('Sourdough')
    await page.getByTestId('reference-create').click()

    const staged = await page.evaluate(() => window.$nuxt.$store.getters['druxtIce/resources'])
    // Added, removed and added again is one change, not three.
    expect(staged.filter((r) => r.type === 'taxonomy_term--tags')).toHaveLength(1)
  })

  test('an image is held until there is somewhere to send it', async ({ page }) => {
    const writes = await stubBackend(page)
    await openForm(page)

    await page.getByTestId('image-input').setInputFiles({
      name: 'red.png',
      mimeType: 'image/png',
      buffer: PNG,
    })

    // Choosing a picture must not need a backend, the same as every other edit.
    await expect(page.getByTestId('image-preview')).toBeVisible()
    await expect(page.getByTestId('image-pending')).toBeVisible()
    expect(writes).toEqual([])
  })

  test('the field says which files it will take', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    await page.getByTestId('image-input').setInputFiles({
      name: 'notes.txt',
      mimeType: 'text/plain',
      buffer: Buffer.from('not an image'),
    })

    // Told before committing everything else along with it.
    await expect(page.getByTestId('image-error')).toContainText('png')
    await expect(page.getByTestId('image-preview')).toHaveCount(0)
  })

  test('committing sends the bytes, then points the field at them', async ({ page }) => {
    const writes = await stubBackend(page)
    await openForm(page)

    await page.getByTestId('image-input').setInputFiles({
      name: 'red.png',
      mimeType: 'image/png',
      buffer: PNG,
    })
    await page.getByTestId('image-alt').fill('A small red square')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')

    await page.evaluate(
      ([token]) =>
        window.$nuxt.$store.dispatch('druxtIce/commit', {
          backendUrl: 'http://backend.test',
          token,
        }),
      ['stub-token']
    )

    const upload = writes.find((w) => w.url.endsWith('/field_image'))
    // The bytes go to the field's own route as an octet stream. JSON:API's
    // media type here is a 415, and without the disposition there is no
    // filename at all.
    expect(upload.url).toBe('http://backend.test/jsonapi/node/article/field_image')
    expect(upload.contentType).toBe('application/octet-stream')
    expect(upload.disposition).toBe('file; filename="red.png"')
    expect(upload.bytes).toBe(PNG.length)

    // Then the entity is pointed at whatever came back, not at the id the
    // browser invented, and the alt goes with it: a relationship sent without
    // meta answers 200 and silently clears the alt.
    const patch = writes.find((w) => w.method === 'PATCH')
    const image = patch.body.data.relationships.field_image.data
    expect(image.id).toBe('uploaded-file-id')
    expect(image.meta.alt).toBe('A small red square')
  })

  test('an image put in the body is sent with the sign-in, straight away', async ({ page }) => {
    const writes = await stubBackend(page)
    await openForm(page)

    // CKEditor builds its interface beside the element it was given, so look
    // in the component around it. The image button is a file input.
    const editor = page.locator('.authoring-wysiwyg')
    await expect(editor.locator('.ck-editor__editable')).toBeVisible()
    await editor.locator('input[type=file]').first().setInputFiles({
      name: 'red.png',
      mimeType: 'image/png',
      buffer: PNG,
    })

    // Through the Druxt client, so the token it carries goes with it. Sent
    // when inserted, not held: there is a backend and somebody signed in.
    await expect.poll(() => writes.filter((w) => w.url.endsWith('/field_image')).length).toBe(1)
    const upload = writes.find((w) => w.url.endsWith('/field_image'))
    expect(upload.url).toBe('http://backend.test/jsonapi/node/article/field_image')
    expect(upload.authorization).toBe('Bearer stub-token')
    expect(upload.contentType).toBe('application/octet-stream')

    // The picture points at Drupal, and records the file so Drupal keeps it.
    const data = () =>
      page.evaluate(() => document.querySelector('.ck-editor__editable').ckeditorInstance.getData())
    await expect.poll(data).toContain('data-entity-uuid="uploaded-file-id"')
    expect(await data()).toContain('src="http://backend.test/sites/default/files/red.png"')
  })

  test('an image the backend refuses is held with the change, not lost', async ({ page }) => {
    const writes = await stubBackend(page, {
      answerUpload: () => ({ status: 401, body: { errors: [{ status: '401' }] } }),
    })
    await openForm(page)

    const editor = page.locator('.authoring-wysiwyg')
    await expect(editor.locator('.ck-editor__editable')).toBeVisible()
    await editor.locator('input[type=file]').first().setInputFiles({
      name: 'red.png',
      mimeType: 'image/png',
      buffer: PNG,
    })

    // It was tried, with the sign-in, and refused.
    await expect.poll(() => writes.filter((w) => w.url.endsWith('/field_image')).length).toBe(1)

    // The body keeps the picture as a data URL until the change is sent.
    const data = () =>
      page.evaluate(() => document.querySelector('.ck-editor__editable').ckeditorInstance.getData())
    await expect.poll(data).toContain('src="data:image/png;base64,')

    // Staging carries the bytes with the change, keyed by that data URL. Read
    // from the cart entry: the resources getter leaves the bytes off, since
    // they are uploaded on their own when the change is sent.
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')
    const staged = await page.evaluate(
      () => Object.values(window.$nuxt.$store.state.druxtIce.entries)[0]
    )
    const held = Object.values(staged.bodyImages || {})
    expect(held).toHaveLength(1)
    expect(held[0].name).toBe('red.png')
    expect(held[0].dataUrl).toMatch(/^data:image\/png;base64,/)
    expect(staged.attributes.body.value).toContain(held[0].dataUrl)
  })

  test('a save the backend refuses is explained at the field it points at', async ({ page }) => {
    await stubBackend(page, {
      answerWrite: (request) =>
        request.method() === 'PATCH'
          ? {
              status: 422,
              body: {
                errors: [
                  {
                    status: '422',
                    detail:
                      'body.0.value: Body: Decipher.EmDash: Use a comma, a full stop or a colon instead of an em dash. (line 1: "—")',
                    source: { pointer: '/data/attributes/body/value' },
                  },
                ],
              },
            }
          : null,
    })
    await openForm(page)
    await page.getByTestId('field-input').first().fill('A title with — an em dash')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')

    await page.evaluate(() =>
      window.$nuxt.$store.dispatch('druxtIce/commit', {
        backendUrl: 'http://backend.test',
        token: 'stub-token',
      })
    )

    // Still staged, and the cart says why.
    await expect(page.getByTestId('authoring-cart-error')).toContainText('Decipher.EmDash')
    // In the form, which is still open, the reason sits under the field the
    // backend pointed at.
    const refused = page.getByTestId('authoring-field-refused')
    await expect(refused).toHaveCount(1)
    await expect(refused).toContainText('Decipher.EmDash')
    await expect(
      refused.locator('xpath=ancestor::div[contains(@class, "authoring-field")][1]')
    ).toContainText('Body')
  })

  test('a save the backend accepts with alerts shows them, and they do not block', async ({
    page,
  }) => {
    const alert = {
      entity_type: 'node',
      bundle: 'article',
      field: 'body',
      level: 'warning',
      rule: 'Decipher.Very',
      message: "'very' adds nothing. Cut it, or pick a stronger word.",
      line: 1,
    }
    const writes = await stubBackend(page, {
      answerWrite: (request) =>
        request.method() === 'PATCH'
          ? {
              status: 200,
              body: {
                data: { type: 'node--article', id: ARTICLE, attributes: {} },
                meta: { vale: { checked: true, alerts: [alert] } },
              },
            }
          : null,
    })
    await openForm(page)
    await page.getByTestId('field-input').first().fill('A very plain title')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')

    await page.evaluate(() =>
      window.$nuxt.$store.dispatch('druxtIce/commit', {
        backendUrl: 'http://backend.test',
        token: 'stub-token',
      })
    )

    expect(writes.filter((w) => w.method === 'PATCH')).toHaveLength(1)
    // Sent, gone from the cart, and the alert is listed rather than lost.
    await expect(page.getByTestId('authoring-cart-warnings')).toContainText('Decipher.Very')
    await expect(page.getByTestId('authoring-cart-error')).toHaveCount(0)
    await expect(page.getByTestId(`cart-select-${ARTICLE}`)).toHaveCount(0)
  })

  test('staging nothing stages nothing', async ({ page }) => {
    await stubBackend(page)
    await openForm(page)

    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Nothing changed')
  })

  test('editing after staging offers a way to stage the rest, and to drop it', async ({ page }) => {
    // Staging part of an edit and then typing again is neither "not staged" nor
    // "staged and done". The form used to show one control, so after staging
    // the only button was Unstage, and adding the new edits meant undoing the
    // old ones first.
    await stubBackend(page)
    await openForm(page)
    const title = page.getByTestId('field-input').first()

    await title.fill('First edit')
    await expect(page.getByTestId('authoring-discard-edits')).toBeVisible()
    await expect(page.getByTestId('authoring-unstage')).toHaveCount(0)

    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-unstage')).toBeVisible()
    await expect(page.getByTestId('authoring-discard-edits')).toHaveCount(0)

    await title.fill('First edit, then more')
    await expect(page.getByTestId('authoring-stage')).toHaveText('Stage these too')
    await expect(page.getByTestId('authoring-unstage')).toBeVisible()
    await expect(page.getByTestId('authoring-discard-edits')).toBeVisible()

    // Discard drops only the unsent part. What was staged stays staged.
    await page.getByTestId('authoring-discard-edits').click()
    await expect(title).toHaveValue('First edit')
    await expect(page.getByTestId('authoring-unstage')).toBeVisible()
  })

  test('discarding an unstaged edit goes back to what was staged, not to the backend', async ({
    page,
  }) => {
    await stubBackend(page)
    // Stage something, change it again, then throw away only the second change.
    // The form used to jump all the way back to the backend's version, taking the
    // staged work with it: an image staged into a body vanished this way.
    await openForm(page)

    const title = page.getByTestId('field-input').first()
    await title.fill('The staged title')
    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-unstage')).toBeVisible()

    await title.fill('A further edit nobody kept')
    const discard = page.locator('[data-testid^="cart-discard-draft-"]').first()
    await expect(discard).toBeVisible()
    await discard.click()

    await expect(title).toHaveValue('The staged title')
  })
})

// Vale in the browser. The stub backend has no Vale module, so these also
// prove the fallback: the rules come from the copy built into the site.
test.describe('Vale while editing', () => {
  // Loading the engine is 22 MB from the local server, once per test.
  test.slow()

  test('a visitor downloads none of it', async ({ page }) => {
    const asked = []
    page.on('request', (request) => {
      if (/\/vale[-/]/.test(new URL(request.url()).pathname)) asked.push(request.url())
    })
    await page.goto('/', { waitUntil: 'networkidle' })
    await appReady(page)
    expect(asked).toEqual([])
  })

  test('the Vale plugin marks a flagged phrase in the body, and the mark goes when fixed', async ({
    page,
  }) => {
    await stubBackend(page)
    await openForm(page)

    const body = page.locator('.authoring-wysiwyg .ck-editor__main > .ck-editor__editable').first()
    // The module's own plugin, with its button on the toolbar.
    await expect(
      page.locator('.authoring-wysiwyg .ck-toolbar').getByRole('button', { name: /Vale/ })
    ).toBeVisible({ timeout: 60000 })
    await body.click()
    await page.keyboard.press('Control+End')
    await page.waitForTimeout(300)
    await page.keyboard.type(' We will delve into it.')

    await expect(body.locator('.vale-mark').filter({ hasText: 'delve' })).toHaveCount(1, {
      timeout: 60000,
    })

    for (let i = 0; i < ' We will delve into it.'.length; i++)
      await page.keyboard.press('Backspace')
    await expect(body.locator('.vale-mark').filter({ hasText: 'delve' })).toHaveCount(0, {
      timeout: 30000,
    })
  })

  test('only fields the Vale module checks are checked, and the cart counts them', async ({
    page,
  }) => {
    await stubBackend(page)
    await openForm(page)

    // This site's Vale settings check the body, not the title.
    const title = page.getByTestId('field-input').first()
    await title.fill('A very short title')
    await page.waitForTimeout(1500)
    await expect(
      page.locator('[data-druxt-field="title"]').getByTestId('vale-findings')
    ).toHaveCount(0)

    const body = page.locator('.authoring-wysiwyg .ck-editor__main > .ck-editor__editable').first()
    await body.click()
    await page.keyboard.press('Control+End')
    await page.waitForTimeout(300)
    await page.keyboard.type(' A very short tour.')
    await expect(body.locator('.vale-mark').filter({ hasText: 'very' })).toHaveCount(1, {
      timeout: 60000,
    })

    await page.getByTestId('authoring-stage').click()
    await expect(page.getByTestId('authoring-stage-message')).toContainText('Staged')
    // The drawer may already be open on the form; the changes tab is the cart.
    if (!(await page.getByTestId('authoring-cart').isVisible())) {
      await page.getByTestId('authoring-cart-toggle').click()
    }
    await page.getByTestId('cart-tab-changes').click()
    await expect(page.getByTestId(`cart-vale-${ARTICLE}`)).toContainText('1 warning')
  })
})
