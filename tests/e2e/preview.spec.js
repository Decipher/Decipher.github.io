// The node preview page, as consumer_node_preview opens it: a draft that is
// not saved, read from this origin with the editor's cookie.
import { expect, test } from '@playwright/test'

import { appReady, isolateFromPublishedSessions } from './isolate.js'

const UUID = '166e2739-f5e9-4d87-a050-b8bb17130f6e'
const PATH = `/jsonapi/node/article/${UUID}/preview`

/** An article as the preview document carries it, with a title nobody has saved. */
function draft(title) {
  return {
    jsonapi: { version: '1.0' },
    data: {
      type: 'node--article',
      id: UUID,
      attributes: {
        title,
        body: {
          value: '<p>A paragraph that is still being written.</p>',
          processed: '<p>A paragraph that is still being written.</p>',
          format: 'basic_html',
        },
      },
      relationships: {},
    },
    links: { self: { href: `http://127.0.0.1:4173${PATH}` } },
  }
}

test.describe('the node preview', () => {
  test.beforeEach(async ({ page }) => {
    await isolateFromPublishedSessions(page)
  })

  test('renders the draft from the document in the hash, and asks Drupal for nothing else', async ({
    page,
  }) => {
    const asked = []
    await page.route(`**${PATH}`, (route) => {
      asked.push(route.request().headers().accept)
      route.fulfill({
        json: draft('A title nobody saved yet'),
        contentType: 'application/vnd.api+json',
      })
    })
    const fetched = []
    page.on('request', (request) => {
      if (/\/jsonapi\//.test(request.url())) fetched.push(request.url())
    })
    await page.goto(`/preview?vm=default#${PATH}`)
    await appReady(page)
    const preview = page.getByTestId('preview')
    await expect(preview.getByTestId('entity-label')).toHaveText('A title nobody saved yet')
    await expect(preview).toContainText('A paragraph that is still being written.')
    // No editing controls in a preview: the draft is already being edited elsewhere.
    await expect(page.getByTestId('authoring-login-trigger')).toHaveCount(0)
    expect(asked).toEqual(['application/vnd.api+json'])
    expect(fetched).toEqual([`http://127.0.0.1:4173${PATH}`])
  })

  test('a hash that is not a preview path is refused, not fetched', async ({ page }) => {
    const fetched = []
    page.on('request', (request) => {
      if (/\/jsonapi\//.test(request.url())) fetched.push(request.url())
    })
    await page.goto(`/preview#https://evil.example${PATH}`)
    await appReady(page)
    await expect(page.getByTestId('preview-message')).toContainText('no preview to show')
    expect(fetched).toEqual([])
  })

  test('a session Drupal does not accept is said', async ({ page }) => {
    await page.route(`**${PATH}`, (route) => route.fulfill({ status: 403, json: { errors: [] } }))
    await page.goto(`/preview#${PATH}`)
    await appReady(page)
    await expect(page.getByTestId('preview-message')).toContainText(
      'Sign in to Drupal on this site'
    )
  })
})
