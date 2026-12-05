<template>
  <div v-if="$vale && $vale.available" class="mt-1.5" data-testid="vale-findings">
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
        :data-testid="`vale-finding-${alert.Severity}`"
      >
        <span
          class="mr-1.5 rounded px-1 py-0.5 font-mono text-[0.625rem] uppercase tracking-eyebrow"
          :class="severityClass(alert.Severity)"
          >{{ alert.Severity }}</span
        >
        <span class="text-body">{{ alert.Message }}</span>
        <span class="ml-1 font-mono text-[0.6875rem] text-muted">{{ alert.Check }}</span>
      </li>
    </ul>
  </div>
</template>

<script>
/**
 * What Vale says about one field's text, while it is being written.
 *
 * Checked half a second after typing stops, in the browser, with the rules a
 * save is checked with. Advice only: committing still goes to Drupal, which
 * runs Vale itself and can refuse the save.
 *
 * The alerts go to the store too, so the cart can count them, and out as an
 * `alerts` event for an editor that marks them in place.
 */
const PAUSE = 500

export default {
  props: {
    text: { type: String, default: '' },
    /** "html" for formatted text, "txt" for plain text, as the Vale module uses. */
    format: { type: String, required: true },
    entityType: { type: String, required: true },
    entityId: { type: String, required: true },
    field: { type: String, required: true },
    langcode: { type: String, default: 'und' },
  },

  data: () => ({ timer: null, asked: 0 }),

  computed: {
    entry() {
      return this.$store.getters['vale/field'](this.entityType, this.entityId, this.field) || {}
    },
    status() {
      return this.entry.status || null
    },
    alerts() {
      return this.entry.alerts || []
    },
    message() {
      return this.entry.message || ''
    },
  },

  watch: {
    text() {
      this.schedule()
    },
  },

  mounted() {
    this.schedule()
  },

  // The findings stay in the store when the form closes, so the cart can
  // still count them for the change that was staged from it.
  beforeDestroy() {
    clearTimeout(this.timer)
  },

  methods: {
    where() {
      return { type: this.entityType, id: this.entityId, field: this.field }
    },

    schedule() {
      clearTimeout(this.timer)
      this.timer = setTimeout(() => this.check(), PAUSE)
    },

    async check() {
      if (!this.$vale || !this.$vale.available) return
      // A newer check supersedes an older one still out.
      const asked = ++this.asked
      if (!this.text.trim()) {
        this.record({ status: 'checked', alerts: [] })
        return
      }
      this.$store.commit('vale/set', { ...this.where(), status: 'checking', alerts: this.alerts })
      try {
        const alerts = await this.$vale.check(this.text, this.format, this.langcode)
        if (asked === this.asked) this.record({ status: 'checked', alerts })
      } catch (error) {
        if (asked === this.asked) {
          this.record({ status: 'unchecked', alerts: [], message: error.message })
        }
      }
    },

    record(result) {
      this.$store.commit('vale/set', { ...this.where(), ...result })
      this.$emit('alerts', result.alerts || [])
    },

    severityClass(severity) {
      if (severity === 'error') return 'bg-accent text-paper'
      if (severity === 'warning') return 'border border-accent text-accent'
      return 'border border-hairline text-muted'
    },
  },
}
</script>
