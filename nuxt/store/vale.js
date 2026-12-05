/**
 * What Vale says about each field being edited, while it is being edited.
 *
 * Keyed by entity and field, so the cart can count an entry's findings
 * without knowing which fields exist. A field is "checking" while its text is
 * with Vale, "checked" with the alerts that came back, or "unchecked" with the
 * reason Vale did not run. Unchecked is never shown as "no findings".
 */

const key = (type, id, field) => `${type}/${id}/${field}`

export const state = () => ({
  fields: {},
})

export const mutations = {
  set(state, { type, id, field, status, alerts = [], message = null }) {
    state.fields = { ...state.fields, [key(type, id, field)]: { status, alerts, message } }
  },
}

export const getters = {
  field: (state) => (type, id, field) => state.fields[key(type, id, field)] || null,

  /** An entity's findings by severity, and whether any field went unchecked. */
  entry: (state) => (type, id) => {
    const prefix = `${type}/${id}/`
    const counts = { error: 0, warning: 0, suggestion: 0, unchecked: 0 }
    for (const [name, value] of Object.entries(state.fields)) {
      if (!name.startsWith(prefix)) continue
      if (value.status === 'unchecked') counts.unchecked++
      for (const alert of value.alerts || []) {
        if (alert.Severity in counts) counts[alert.Severity]++
      }
    }
    return counts
  },
}
