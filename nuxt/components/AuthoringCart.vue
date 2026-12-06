<template>
  <div class="authoring-cart p-5" data-testid="authoring-cart">
    <div class="mb-3 flex items-baseline justify-between">
      <p class="eyebrow">Edits</p>
      <button
        type="button"
        class="font-mono text-xs text-muted underline hover:text-accent"
        data-testid="authoring-cart-close"
        @click="close"
      >
        Close
      </button>
    </div>

    <!--
      Tabs rather than one long column. The drawer already holds the changes,
      the way to add content and the ways to send it, and block and paragraph
      placement are coming, so the list is data: another panel is an entry here
      rather than a rewrite.
    -->
    <nav class="mb-4 flex gap-4 border-b border-hairline" aria-label="Authoring">
      <button
        v-for="panel of panels"
        :key="panel.id"
        type="button"
        class="-mb-px border-b-2 pb-2 font-mono text-xs uppercase tracking-eyebrow transition-colors"
        :class="
          tab === panel.id
            ? 'border-accent text-accent'
            : 'border-transparent text-muted hover:text-ink'
        "
        :aria-selected="String(tab === panel.id)"
        role="tab"
        :data-testid="`cart-tab-${panel.id}`"
        @click="tab = panel.id"
      >
        {{ panel.label }}<span v-if="panel.count" class="ml-1">{{ panel.count }}</span>
      </button>
    </nav>

    <div v-show="tab === 'add'">
      <AuthoringAdd />
    </div>

    <div v-show="tab === 'changes'">

    <p
      v-if="!count && !unstaged.length"
      class="text-sm text-muted"
      data-testid="authoring-cart-empty"
    >
      Nothing edited yet. Turn on Edit and change something.
    </p>
    <p v-if="count" class="mb-3 text-sm text-body" data-testid="authoring-cart-count">
      {{ count }} {{ count === 1 ? 'change' : 'changes' }} staged, not yet sent anywhere.
    </p>

    <p v-if="!persistent" class="text-sm text-muted mb-3" data-testid="authoring-cart-volatile">
      This browser will not keep them past a reload.
    </p>

    <!--
      Two sections, the way `git status` has two. The cart already holds both
      states; showing them as one list made an unstaged edit look like something
      that was about to be sent.
    -->
    <section v-if="resources.length" class="mb-4">
      <p class="eyebrow mb-2">Staged</p>
      <ul class="space-y-2">
        <li v-for="resource in resources" :key="resource.type + resource.id" class="text-sm">
          <div class="flex items-baseline gap-2">
            <input
              :id="`pick-${resource.type}-${resource.id}`"
              type="checkbox"
              class="authoring-check"
              checked
              :aria-label="`Staged: ${labelFor(resource.id)}`"
              :data-testid="`cart-select-${resource.id}`"
              @change="unstage(resource, $event)"
            />
            <button
              type="button"
              class="flex min-w-0 flex-1 items-baseline gap-1 text-left"
              :aria-expanded="String(isExpanded(resource))"
              data-testid="authoring-cart-expand"
              @click="toggle(resource)"
            >
              <span class="w-3 shrink-0 font-mono text-xs text-muted" aria-hidden="true">
                {{ isExpanded(resource) ? '-' : '+' }}
              </span>
              <!--
                What will actually happen to this, taken from the request the
                commit will make rather than described alongside it. Creating,
                changing and removing read very differently to someone deciding
                what to send.
              -->
              <span
                class="shrink-0 rounded px-1.5 py-0.5 font-mono text-[0.625rem] uppercase tracking-eyebrow"
                :class="methodClass(resource)"
                :title="`${requestMethod(resource)} request`"
                :data-testid="`cart-method-${resource.id}`"
                >{{ methodLabel(resource) }}</span
              >
              <span
                class="truncate"
                :class="resource.deleted ? 'text-muted line-through' : 'text-ink'"
                >{{ labelFor(resource.id) }}</span
              >
              <span v-if="!resource.deleted" class="truncate text-muted">
                {{ fieldNames(resource) }}
              </span>
            </button>
            <button
              type="button"
              class="shrink-0 font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
              :data-testid="`cart-show-${resource.id}`"
              @click="reveal(resource)"
            >
              Show
            </button>
            <button
              type="button"
              class="shrink-0 font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
              :data-testid="`cart-preview-${resource.id}`"
              @click="preview(resource)"
            >
              Preview
            </button>
            <button
              v-if="routeFor(resource)"
              type="button"
              class="shrink-0 font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
              :data-testid="`cart-go-${resource.id}`"
              @click="go(resource)"
            >
              Go
            </button>
          </div>

          <!--
            Images put in a text field before there was anywhere to send them.
            They are in the markup as data URLs, which is to say they are in the
            diff as a hundred characters of base64 and nowhere a reader would
            recognise as a picture. Said plainly instead.
          -->
          <p
            v-if="heldImages(resource).length"
            class="ml-6 font-mono text-[0.6875rem] text-muted"
            :data-testid="`cart-held-images-${resource.id}`"
          >
            carrying {{ heldImages(resource).length }}
            {{ heldImages(resource).length === 1 ? 'image' : 'images' }}:
            {{ heldImages(resource).join(', ') }}
          </p>

          <p
            v-if="dependsOn(resource).length"
            class="ml-6 font-mono text-[0.6875rem] text-muted"
            data-testid="cart-depends"
          >
            needs {{ dependsOn(resource).join(', ') }}
          </p>

          <!-- What is actually going to be sent, rather than a summary of it. -->
          <AuthoringJsonTree
            v-if="isExpanded(resource)"
            :value="wireShape(resource)"
            :before="{ attributes: resource.before || {}, relationships: resource.before || {} }"
            class="ml-6 mt-1 border-l border-hairline pl-2"
          />

          <div class="ml-6 mt-1">
            <button
              type="button"
              class="font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
              :data-testid="`cart-discard-${resource.id}`"
              @click="discardOne(resource)"
            >
              Discard
            </button>
          </div>

          <span
            v-if="errorFor(resource)"
            class="ml-6 block text-accent"
            data-testid="authoring-cart-error"
          >
            {{ errorFor(resource) }}
          </span>
        </li>
      </ul>
    </section>

    <section v-if="unstaged.length" class="mb-4">
      <p class="eyebrow mb-2">Unstaged</p>
      <ul class="space-y-1">
        <li v-for="item in unstaged" :key="item.key" class="text-sm" data-testid="cart-unstaged-row">
          <div class="flex items-baseline gap-2">
          <input
            type="checkbox"
            class="authoring-check"
            :aria-label="`Stage ${item.label}`"
            :data-testid="`cart-stage-${item.id}`"
            @change="stageDraft(item)"
          />
          <button
            type="button"
            class="flex min-w-0 flex-1 items-baseline gap-1 text-left"
            :aria-expanded="String(isExpanded(item))"
            :data-testid="`cart-expand-draft-${item.id}`"
            @click="toggle(item)"
          >
            <span class="w-3 shrink-0 font-mono text-xs text-muted" aria-hidden="true">
              {{ isExpanded(item) ? '-' : '+' }}
            </span>
            <span
              class="shrink-0 rounded border px-1.5 py-0.5 font-mono text-[0.625rem] uppercase tracking-eyebrow"
              :class="item.deleted ? 'border-accent text-accent' : 'border-hairline text-muted'"
              :data-testid="`cart-method-draft-${item.id}`"
              >{{ methodLabel(item) }}</span
            >
            <span :class="item.deleted ? 'text-muted line-through' : 'text-ink'">
              {{ item.label }}
            </span>
            <span v-if="!item.deleted" class="truncate text-muted">{{ item.fields }}</span>
          </button>
          <button
            type="button"
            class="shrink-0 font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
            :data-testid="`cart-show-draft-${item.id}`"
            @click="reveal(item)"
          >
            Show
          </button>
          <button
            type="button"
            class="shrink-0 font-mono text-[0.6875rem] uppercase tracking-eyebrow text-muted underline hover:text-accent"
            :data-testid="`cart-discard-draft-${item.id}`"
            @click="discardDraft(item)"
          >
            Discard
          </button>
          </div>

          <!-- What ticking the box would stage. -->
          <AuthoringJsonTree
            v-if="isExpanded(item)"
            :value="item.shape"
            class="ml-6 mt-1 border-l border-hairline pl-2"
            :data-testid="`cart-draft-json-${item.id}`"
          />
        </li>
      </ul>
      <p class="mt-2 text-sm text-muted">
        Kept, and not sent. Tick one to stage it.
      </p>
    </section>

    <p v-if="refusal" class="mb-3 text-sm text-accent" data-testid="cart-refusal">{{ refusal }}</p>
    </div>

    <div v-show="tab === 'send'">

    <div v-if="count" class="flex flex-wrap gap-2">
      <button
        type="button"
        class="rounded bg-accent px-3 py-1.5 text-sm text-accent-contrast hover:opacity-90 disabled:opacity-60"
        :disabled="!canCommit || committing"
        data-testid="authoring-cart-commit"
        @click="commit"
      >
        {{ committing ? 'Sending...' : 'Commit to backend' }}
      </button>
      <button
        type="button"
        class="rounded bg-accent px-3 py-1.5 text-sm text-accent-contrast hover:opacity-90 disabled:opacity-60"
        :disabled="!githubReady || opening"
        data-testid="authoring-cart-pr"
        @click="openPullRequest"
      >
        {{ opening ? 'Opening...' : canWriteRepository ? 'Open a pull request' : 'Suggest an edit' }}
      </button>
      <button
        type="button"
        class="rounded border border-hairline px-3 py-1.5 text-sm text-body hover:border-ink"
        data-testid="authoring-cart-download"
        @click="download"
      >
        Download for a change request
      </button>
      <button
        type="button"
        class="rounded border border-hairline px-3 py-1.5 text-sm text-body hover:border-ink"
        data-testid="authoring-cart-discard"
        @click="discard"
      >
        Discard
      </button>
    </div>

    <p v-if="!canCommit" class="text-sm text-muted mt-3" data-testid="authoring-cart-blocked">
      {{ blockedReason }}
    </p>

    <!--
      Inside the Send panel, because that is what it is for. It escaped it
      once and rendered under every tab, so an author looking at their
      changes was shown a repository field and a sign-in button as well.

      This is the second destination. A backend is for validating against a
      real site; this is for getting the work reviewed and published, and
      needs neither a backend nor a session.

      Not gated on having staged something, though. Signing in is what lets an
      author start a backend, so requiring an edit first meant arriving at an
      empty site with no way to get one.
    -->
    <div class="mt-4">
      <p class="eyebrow mb-2">GitHub</p>
      <AuthoringGithub />
      <p v-if="pullRequest" class="mt-2 text-sm text-body" data-testid="authoring-cart-pr-open">
        <template v-if="suggested">
          Suggested in
          <a :href="pullRequest" target="_blank" rel="noreferrer noopener">a pull request</a>. A
          maintainer decides whether it is applied.
        </template>
        <template v-else>
          Opened
          <a :href="pullRequest" target="_blank" rel="noreferrer noopener">the pull request</a>.
        </template>
      </p>
      <p v-if="prError" class="mt-2 text-sm text-accent" data-testid="authoring-cart-pr-error">
        {{ prError }}
      </p>
    </div>

    </div>

    <AuthoringPreview
      v-if="previewing"
      :type="previewing.type"
      :uuid="previewing.id"
      @close="previewing = null"
    />

    <p v-if="result" class="text-sm text-muted mt-3" data-testid="authoring-cart-result">
      {{ result }}
    </p>
    <!--
      Drupal said no because of who is signed in, not because of the content.
      Its permissions stand; what this offers is the other door: the same
      changes as a suggestion, which a maintainer can apply.
    -->
    <div v-if="forbidden" class="mt-3 text-sm text-body" data-testid="cart-forbidden">
      <p>
        Drupal does not let this account make
        {{ forbidden === 1 ? 'one of these changes' : `${forbidden} of these changes` }}.
        You can suggest {{ forbidden === 1 ? 'it' : 'them' }} as an edit instead, and a maintainer
        decides whether {{ forbidden === 1 ? 'it is' : 'they are' }} applied.
      </p>
      <button
        type="button"
        class="mt-2 rounded border border-hairline px-3 py-1.5 text-sm text-body hover:border-ink disabled:opacity-60"
        :disabled="opening"
        data-testid="cart-suggest"
        @click="suggest"
      >
        Suggest an edit
      </button>
      <p v-if="!githubReady" class="mt-2 text-muted" data-testid="cart-suggest-sign-in">
        Sign in to GitHub below to send it.
      </p>
    </div>
    <!-- Accepted, with something to say: alerts that did not block the save. An
         alert box, not muted text: a warning that reads like a footnote is a
         warning nobody sees. -->
    <ul
      v-if="warnings.length"
      class="mt-2 space-y-1 rounded border border-amber-500 bg-amber-50 p-2 text-sm text-amber-900 dark:bg-amber-950 dark:text-amber-100"
      role="status"
      data-testid="authoring-cart-warnings"
    >
      <li class="font-semibold">Saved, with {{ warnings.length === 1 ? 'a warning' : `${warnings.length} warnings` }}</li>
      <li v-for="(line, i) in warnings" :key="i">{{ line }}</li>
    </ul>
  </div>
</template>

<script>
import {
  dependencyMap,
  exportCart,
  exportSummary,
  requestMethod,
  requiredBy,
  tidyResource,
} from '@druxt-contrib/inline-content-edit'
import { openChangeRequest } from '../lib/github-client.mjs'
import { withBase } from '../lib/github.mjs'
import { findAnchor } from '@druxt-contrib/anchors'

export default {
  name: 'AuthoringCart',

  data() {
    return {
      result: null,
      /** How many writes Drupal refused for who is signed in (403), or 0. */
      forbidden: 0,
      /** Whether the last pull request was a suggestion from a fork. */
      suggested: false,
      expanded: {},
      refusal: null,
      opening: false,
      pullRequest: null,
      prError: null,
      previewing: null,
      tab: 'changes',
    }
  },

  computed: {
    /** One line per alert an accepted write came back with. */
    warnings() {
      return this.$store.getters['druxtIce/warnings'].flatMap(({ type, alerts }) =>
        alerts.map(
          (alert) =>
            `${type.split('--')[1] || type} ${alert.field || ''}: ${alert.level || 'warning'}, ${alert.rule || ''}: ${alert.message || ''}`
        )
      )
    },

    count() {
      return this.$store.getters['druxtIce/count']
    },
    resources() {
      return this.$store.getters['druxtIce/staged']
    },
    persistent() {
      return this.$store.state.druxtIce.persistent
    },
    committing() {
      return this.$store.state.druxtIce.committing
    },
    backendUrl() {
      return this.$druxtIce && this.$druxtIce.state.url
    },
    token() {
      return this.$druxtIce.auth && this.$druxtIce.auth.token
    },
    canCommit() {
      return Boolean(this.backendUrl && this.token)
    },
    /** Edits kept but not staged, listed apart from what is going to be sent. */
    unstaged() {
      const drafts = this.$store.state.druxtIce.drafts || {}
      return Object.entries(drafts).map(([key, draft]) => {
        const [type, id] = key.split(':')
        const attributes = draft.attributes || {}
        return {
          key,
          type,
          id,
          deleted: Boolean(draft.deleted),
          label: attributes.title || attributes.name || this.labelOnPage(type, id) || type,
          fields: Object.keys({ ...attributes, ...(draft.relationships || {}) }).join(', '),
          // What ticking the box would put in the cart, so it can be looked at
          // before it is decided rather than after.
          shape: {
            type,
            id,
            attributes,
            ...(draft.relationships ? { relationships: draft.relationships } : {}),
          },
        }
      })
    },

    /**
     * The panels, as data.
     *
     * Block placement and paragraph ordering are both coming, and both are a
     * surface of their own rather than another list in this one, so this stays
     * a list to add to.
     */
    panels() {
      return [
        { id: 'changes', label: 'Changes', count: this.count + this.unstaged.length },
        { id: 'add', label: 'Add' },
        { id: 'send', label: 'Send' },
      ]
    },

    githubReady() {
      return this.$authoringGithub && this.$authoringGithub.signedIn
    },

    /** False for a GitHub account that can only suggest, from a fork. */
    canWriteRepository() {
      const github = this.$authoringGithub
      return !github || github.state.canWrite !== false
    },

    // Says which half is missing, because "cannot commit" on its own sends
    // people looking in the wrong place.
    blockedReason() {
      if (!this.backendUrl) return 'Connect a backend to commit these.'
      if (!this.token) return 'Sign in to commit these.'
      return ''
    },
  },

  watch: {
    /**
     * Go back to the changes when there are none left to send.
     *
     * Discarding everything from the Send panel leaves the reader looking at
     * destinations for work that no longer exists, and the one thing worth
     * saying, that the cart is empty, on a panel they are not on.
     */
    count(to) {
      if (!to && !this.unstaged.length && this.tab === 'send') this.tab = 'changes'
    },
  },

  methods: {
    /** What this change cannot be sent without, named rather than by id. */
    dependsOn(resource) {
      const map = dependencyMap(this.resources)
      return (map.get(resource.id) || []).map((id) => this.labelFor(id))
    },

    labelFor(id) {
      const resource = this.resources.find((r) => r.id === id)
      if (!resource) return id
      const attributes = resource.attributes || {}
      // A deletion carries no fields at all, and an edit carries only what
      // changed, so the title is often not among them. The page knows it.
      return (
        attributes.title ||
        attributes.name ||
        this.labelOnPage(resource.type, resource.id) ||
        resource.type
      )
    },

    /**
     * Send the cart to GitHub as a pull request.
     *
     * The cart is left exactly as it is on success as well as on failure: what
     * has been proposed has not yet been published, and clearing it would tell
     * the author their work had landed when it is waiting for review.
     */
    async openPullRequest() {
      this.opening = true
      this.pullRequest = null
      this.prError = null

      const state = this.$authoringGithub.state
      const result = await openChangeRequest({
        repository: state.repository,
        token: state.token,
        exported: withBase(
          exportCart(this.$store.state.druxtIce.entries),
          this.$store.state.druxtIce.entries
        ),
        base: state.defaultBranch,
        fork: state.canWrite === false,
        fetch: window.fetch.bind(window),
      })

      this.opening = false
      if (result.ok) {
        this.pullRequest = result.url
        this.suggested = Boolean(result.suggested)
      } else this.prError = result.reason
    },

    /** The document that will be sent, without the cart's own bookkeeping. */
    wireShape(resource) {
      return tidyResource(resource)
    },

    /** What the page is calling this, when the change itself does not say. */
    labelOnPage(type, id) {
      const entity = findAnchor(document, { entity: id, type })
      const el = entity && entity.querySelector('[data-testid="entity-label"]')
      return el ? el.textContent.trim() : ''
    },

    /**
     * Unstage, unless something staged still needs it.
     *
     * Said, not silently corrected: re-ticking a box the author just unticked
     * teaches them the control does not work. The refusal names what needs it.
     */
    unstage(resource, event) {
      this.refusal = null
      const staged = this.resources.map((r) => r.id)
      const needed = requiredBy(resource.id, staged, this.resources)
      if (needed.length) {
        this.refusal = `${this.labelFor(needed[0])} references this, so it stays staged.`
        // The browser has already ticked the box off. Nothing else changed, so
        // Vue will not re-render it, and the box would sit there claiming a
        // state the cart does not have.
        if (event && event.target) event.target.checked = true
        return
      }
      this.$store.dispatch('druxtIce/unstage', {
        type: resource.type,
        id: resource.id,
      })
    },

    stageDraft(item) {
      this.refusal = null
      this.$store.dispatch('druxtIce/stageDraft', { type: item.type, id: item.id })
    },

    /**
     * Throw a change away, unless something else in the cart needs it.
     *
     * The same rule as unstaging, and more important here: unstaging leaves the
     * resource in the cart to be found again, discarding does not. Without this
     * an author could discard a new tag while the article referencing it stayed,
     * and the commit would go out with a relationship pointing at nothing.
     */
    discardOne(resource) {
      this.refusal = null
      const needed = requiredBy(
        resource.id,
        this.resources.map((r) => r.id),
        this.resources
      )
      if (needed.length) {
        this.refusal = `${this.labelFor(needed[0])} references this, so it cannot be discarded.`
        return
      }
      this.$store.dispatch('druxtIce/discardOne', {
        type: resource.type,
        id: resource.id,
      })
    },

    discardDraft(item) {
      this.$store.dispatch('druxtIce/clearDraft', { type: item.type, id: item.id })
    },

    /** As the site will render it, in whichever display is asked for. */
    preview(resource) {
      this.refusal = null
      this.previewing = { type: resource.type, id: resource.id }
    },

    /**
     * Where this content lives, if it has somewhere.
     *
     * New content has no route until it exists, so the control is not offered
     * for it rather than offered and broken.
     */
    routeFor(resource) {
      if (resource.isNew) return null
      const attributes = resource.attributes || {}
      const alias = ((attributes.path || {}).alias || '').trim()
      if (alias) return alias
      const entity = findAnchor(document, { entity: resource.id, type: resource.type })
      const onPage = entity && entity.querySelector('[data-testid="entity-link"]')
      return onPage ? onPage.getAttribute('href') : null
    },

    go(resource) {
      const route = this.routeFor(resource)
      if (route) this.$router.push(route)
    },

    /**
     * Take the reader to the thing the row is about.
     *
     * The drawer sits beside a page that may be long, and a list of changes you
     * then have to go and find is most of a navigation problem.
     */
    reveal(item) {
      const entity = findAnchor(document, { entity: item.id, type: item.type })
      if (!entity) {
        this.refusal = 'That content is not on this page.'
        return
      }
      this.refusal = null

      // The fields that actually changed, where the page is showing them.
      // Falling back to the whole entity for a deletion, which is about all of
      // it, and for a change to something this display does not render.
      const changed = Object.keys({
        ...(item.attributes || {}),
        ...(item.relationships || {}),
      })
      const found = changed
        .map((field) => findAnchor(entity, { field }))
        .filter(Boolean)
      const targets = found.length ? found : [entity]

      targets[0].scrollIntoView({ behavior: 'smooth', block: 'center' })
      for (const target of targets) target.classList.add('is-revealed')
      window.setTimeout(() => {
        for (const target of targets) target.classList.remove('is-revealed')
      }, 1800)
    },

    /** One resource's own tree, open or shut. Shut by default: the drawer is a
     * list first, and a reader opens the one they care about. */
    /** The names of any images this change is carrying in its markup. */
    heldImages(resource) {
      return Object.values((resource || {}).bodyImages || {}).map((file) => file.name)
    },

    isExpanded(resource) {
      return Boolean(this.expanded[this.expandKey(resource)])
    },

    /**
     * One row's key.
     *
     * Drafts are namespaced. The same entity can be staged and have a draft on
     * top of it, and without this they shared a key, so opening one opened the
     * other and the `+` on the row you had not touched flipped to `-`.
     */
    expandKey(resource) {
      return `${resource.key ? 'draft:' : ''}${resource.type}${resource.id}`
    },

    toggle(resource) {
      const key = this.expandKey(resource)
      this.$set(this.expanded, key, !this.expanded[key])
    },

    close() {
      this.$store.dispatch('druxtIce/setDrawerOpen', false)
    },

    /** The verb the commit will use, and a word for it. */
    methodLabel(resource) {
      return { POST: 'New', DELETE: 'Delete', PATCH: 'Update' }[this.requestMethod(resource)]
    },

    requestMethod(resource) {
      return requestMethod(resource)
    },

    methodClass(resource) {
      if (resource.deleted) return 'bg-accent text-accent-contrast'
      if (resource.isNew) return 'border border-accent text-accent'
      return 'border border-hairline text-muted'
    },

    fieldNames(resource) {
      if (resource.deleted) return ''
      const fields = Object.keys({ ...resource.attributes, ...resource.relationships })
      return fields.length ? fields.join(', ') : 'new'
    },

    errorFor(resource) {
      return this.$store.getters['druxtIce/errorFor'](resource.type, resource.id)
    },

    async commit() {
      this.result = null
      this.forbidden = 0
      // The request the cart would have used, watched for writes Drupal refuses
      // because of who is signed in. The store keeps only each refusal's
      // message, and a 403 is the one that has another way through.
      const ice = this.$druxtIce
      const send = (ice && ice.auth && ice.auth.request) || window.fetch.bind(window)
      const outcome = await this.$store.dispatch('druxtIce/commit', {
        backendUrl: this.backendUrl,
        token: this.token,
        fetch: async (url, init = {}) => {
          const response = await send(url, init)
          if (response.status === 403 && (init.method || 'GET') !== 'GET') this.forbidden++
          return response
        },
      })
      this.result = outcome.ok
        ? `Sent ${outcome.sent}. The backend has them now.`
        : outcome.reason || `Sent ${outcome.sent}, ${outcome.failed} rejected and still staged.`
    },

    /**
     * The changes Drupal refused, sent as a suggestion instead.
     *
     * The whole cart, as the pull request route always sends: what was
     * accepted has already left it, so what remains is what was refused, and
     * anything still waiting with it.
     */
    suggest() {
      this.tab = 'send'
      if (this.githubReady) this.openPullRequest()
    },

    /**
     * Hand the cart over as a file.
     *
     * The path that needs no backend: the same resources, as a document to
     * attach to a change request. Not a fetch, because there is deliberately
     * nothing to send it to.
     */
    download() {
      const entries = this.$store.state.druxtIce.entries
      const blob = new Blob([JSON.stringify(withBase(exportCart(entries), entries), null, 2)], {
        type: 'application/json',
      })
      const url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = 'authoring-cart.json'
      link.click()
      URL.revokeObjectURL(url)
      this.result = exportSummary(entries)
    },

    discard() {
      this.$store.dispatch('druxtIce/discardAll')
      this.result = null
    },
  },
}
</script>

<style>
/*
 * The drawer is monospace and square, and a native checkbox is neither: it
 * arrives rounded, blue and sized to whatever the browser thinks, which reads
 * as a form control dropped into a design rather than part of one.
 *
 * Drawn rather than tinted, because `accent-color` cannot change the shape and
 * the shape is most of the problem.
 */
input.authoring-check {
  appearance: none;
  -webkit-appearance: none;
  flex: none;
  width: 0.875rem;
  height: 0.875rem;
  margin: 0;
  /* Darker than a hairline: at hairline weight an empty box reads as a
     disabled one rather than as something to tick. */
  border: 1px solid rgb(var(--c-muted));
  background-color: rgb(var(--c-paper));
  cursor: pointer;
  position: relative;
  top: 0.125rem;
  transition:
    border-color 120ms,
    background-color 120ms;
}

input.authoring-check:hover {
  border-color: rgb(var(--c-accent));
}

input.authoring-check:focus-visible {
  outline: 2px solid rgb(var(--c-accent));
  outline-offset: 1px;
}

input.authoring-check:checked {
  /* The palette is raw channels, so every use goes through rgb(). `--accent`
     does not exist, and an invalid shorthand silently leaves the box
     transparent with a white tick drawn on nothing. */
  background-color: rgb(var(--c-accent));
  border-color: rgb(var(--c-accent));
}

/* A tick, drawn as two borders rotated, so it needs no font and no image. */
input.authoring-check:checked::after {
  content: '';
  position: absolute;
  left: 0.25rem;
  top: 0.0625rem;
  width: 0.25rem;
  height: 0.5rem;
  border: solid rgb(var(--c-accent-contrast));
  border-width: 0 1.5px 1.5px 0;
  transform: rotate(45deg);
}
</style>
