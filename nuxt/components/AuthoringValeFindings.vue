<template>
  <div v-if="checked" class="mt-1.5" data-testid="vale-findings">
    <p
      v-if="status === 'unchecked'"
      class="font-mono text-[0.6875rem] text-muted"
      data-testid="vale-unchecked"
    >
      Vale did not run: {{ message }}
    </p>
    <ul v-else-if="alerts.length" class="space-y-1">
      <li
        v-for="(alert, index) of alerts"
        :key="index"
        class="text-sm"
        :data-testid="`vale-finding-${alert.level}`"
      >
        <span
          class="mr-1.5 rounded px-1 py-0.5 font-mono text-[0.625rem] uppercase tracking-eyebrow"
          :class="levelClass(alert.level)"
          >{{ alert.level }}</span
        >
        <span class="text-body">{{ alert.message }}</span>
        <span class="ml-1 font-mono text-[0.6875rem] text-muted">{{ alert.rule }}</span>
      </li>
    </ul>
  </div>
</template>

<script>
/**
 * What Vale says about a plain text field, while it is being written.
 *
 * Formatted text gets the Vale module's own CKEditor plugin. A plain text box
 * has no editor to mark, so its findings are listed under it. Both go through
 * the module's Drupal.vale.lint(), with the field's own settings, and only for
 * a field the module checks.
 *
 * Advice only: committing still goes to Drupal, which runs Vale itself and
 * can refuse the save.
 */
const PAUSE = 500

export default {
  props: {
    text: { type: String, default: '' },
    /** `{ resourceType, entityType, bundle, field, id, langcode }`. */
    target: { type: Object, required: true },
  },

  data: () => ({ timer: null, asked: 0, checked: false, failure: null }),

  computed: {
    entry() {
      const { resourceType, id, field } = this.target
      return this.$store.getters['vale/field'](resourceType, id, field) || {}
    },
    status() {
      return this.failure ? 'unchecked' : this.entry.status || null
    },
    alerts() {
      return this.entry.alerts || []
    },
    message() {
      return this.failure || this.entry.message || 'the check failed.'
    },
  },

  watch: {
    text() {
      this.schedule()
    },
  },

  async mounted() {
    const { entityType, bundle, field } = this.target
    this.checked = Boolean(await this.$vale.field(entityType, bundle, field))
    if (this.checked) this.schedule()
  },

  // The findings stay in the store when the form closes, so the cart can
  // still count them for the change that was staged from it.
  beforeDestroy() {
    clearTimeout(this.timer)
  },

  methods: {
    schedule() {
      if (!this.checked) return
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.check(), PAUSE)
    },

    async check() {
      // A newer check supersedes an older one still out.
      const asked = ++this.asked
      try {
        await this.$vale.check({ ...this.target, text: this.text, format: null })
        if (asked === this.asked) this.failure = null
      } catch (error) {
        if (asked === this.asked) this.failure = error.message
      }
    },

    levelClass(level) {
      if (level === 'error') return 'bg-accent text-paper'
      if (level === 'warning') return 'border border-accent text-accent'
      return 'border border-hairline text-muted'
    },
  },
}
</script>
