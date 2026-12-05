<template>
  <!--
    A preview's layout: the page and nothing else.

    No site header and no Drupal regions. A preview shows inside Drupal's own
    preview page, so the site's chrome would offer a sign-in and an edit mode
    for a draft that is being edited in Drupal. And the default layout hands
    the page body to Drupal's regions once a backend connects, which would
    render the saved node instead of the draft.
  -->
  <div class="min-h-screen bg-paper">
    <Nuxt />
  </div>
</template>
