<?php

/**
 * @file
 * Whether a change request was made from content that has since changed.
 *
 * Each edited resource in a request says what its changed fields held when the
 * author began, as JSON:API `meta.before`. If Drupal now has something else in
 * one of them, someone changed that field since, and applying the request would
 * put the old version back over theirs.
 *
 * Its own file, rather than inside apply-change-request, so it can be checked
 * against a real site without applying anything: check-change-request-conflicts
 * calls it on requests it builds from the site's own content.
 */

declare(strict_types=1);

namespace DecipheredDevTools;

use Drupal\Core\Entity\FieldableEntityInterface;

/**
 * Lists the conflicts in a change request, empty when there are none.
 *
 * @param array $document
 *   The decoded change request.
 *
 * @return string[]
 *   One line per conflicting field, or per entity that no longer exists.
 */
function change_request_conflicts(array $document): array {
  $repository = \Drupal::service('entity.repository');
  $deletions = [];
  foreach ($document['deletions'] ?? [] as $deletion) {
    $deletions[$deletion['id']] = TRUE;
  }

  $conflicts = [];
  foreach ($document['resources'] ?? [] as $resource) {
    if (isset($deletions[$resource['id']])) {
      continue;
    }
    $entity_type = explode('--', $resource['type'])[0];
    $entity = $repository->loadEntityByUuid($entity_type, $resource['id']);
    $before = $resource['meta']['before'] ?? NULL;
    if (!is_array($before) || $before === []) {
      // New content has nothing to conflict with. An edit to something that
      // exists, with nothing to check it against, is refused: applying it
      // unchecked is exactly what this is here to stop.
      if ($entity && (!empty($resource['attributes']) || !empty($resource['relationships']))) {
        $conflicts[] = sprintf('%s %s: the request does not say what it was changed from.', $resource['type'], $resource['id']);
      }
      continue;
    }
    if (!$entity) {
      $conflicts[] = sprintf('%s %s no longer exists.', $resource['type'], $resource['id']);
      continue;
    }
    foreach ($before as $field => $was) {
      if (!$entity->hasField($field)) {
        continue;
      }
      $current = $entity->get($field);
      if (in_array($current->getFieldDefinition()->getType(), ['entity_reference', 'file', 'image'], TRUE)) {
        // A relationship: which entities it points at, in order, with the alt
        // and title text an image carries. Someone changing only an image's
        // alt text is a change too, and the request would put the old text
        // back.
        $then = relationship_from_request($was);
        $now = [];
        foreach ($current as $item) {
          if ($item->entity) {
            $now[] = ['id' => $item->entity->uuid()] + $item->getValue();
          }
        }
        $now = relationship_from_values($now);
        if ($then !== $now) {
          $conflicts[] = sprintf('%s %s: %s changed since this edit began.', $resource['type'], $resource['id'], $field);
        }
        continue;
      }
      // Read the way the apply reads it, then through the same set(), so both
      // sides are normalised alike. A clone, so the entity is never touched.
      $probe = clone $entity;
      $probe->set($field, attribute_value($entity, $field, $was));
      if (!$probe->get($field)->equals($current)) {
        $conflicts[] = sprintf('%s %s: %s changed since this edit began.', $resource['type'], $resource['id'], $field);
      }
    }
  }
  return $conflicts;
}

/**
 * A relationship as the request gives it: [uuid, alt, title] per item.
 *
 * @param mixed $was
 *   The relationship's JSON:API value, `{data: ...}`, or its data alone.
 *
 * @return list<array{string, string, string}>
 *   One entry per item, in order. A missing alt or title is ''.
 */
function relationship_from_request(mixed $was): array {
  $data = is_array($was) && array_key_exists('data', $was) ? $was['data'] : $was;
  $items = $data === NULL ? [] : (array_is_list((array) $data) ? (array) $data : [$data]);
  return array_values(array_map(static fn ($item) => [
    (string) ($item['id'] ?? ''),
    (string) (($item['meta'] ?? [])['alt'] ?? ''),
    (string) (($item['meta'] ?? [])['title'] ?? ''),
  ], $items));
}

/**
 * A relationship as Drupal holds it, in the same shape.
 *
 * @param list<array<string, mixed>> $items
 *   Each item's stored values, with the target's uuid under 'id'.
 *
 * @return list<array{string, string, string}>
 *   One entry per item, in order. A missing alt or title is ''.
 */
function relationship_from_values(array $items): array {
  return array_values(array_map(static fn ($item) => [
    (string) ($item['id'] ?? ''),
    (string) ($item['alt'] ?? ''),
    (string) ($item['title'] ?? ''),
  ], $items));
}

/**
 * An attribute's value as JSON:API sends it, in the form set() takes.
 *
 * Most values are the same either way. A timestamp is not: JSON:API sends
 * "Authored on" as an RFC 3339 date, and Drupal stores a number. JSON:API's
 * own serializer reads it back, so a request means what a PATCH would.
 *
 * @param \Drupal\Core\Entity\FieldableEntityInterface $entity
 *   The entity the value is for.
 * @param string $field
 *   The field's name.
 * @param mixed $value
 *   The attribute's value in the request.
 *
 * @return mixed
 *   The value to pass to set().
 */
function attribute_value(FieldableEntityInterface $entity, string $field, mixed $value): mixed {
  if ($value === NULL) {
    return NULL;
  }
  $definition = $entity->getFieldDefinition($field);
  $resource_type = \Drupal::service('jsonapi.resource_type.repository')->get($entity->getEntityTypeId(), $entity->bundle());
  return \Drupal::service('jsonapi.serializer')->denormalize($value, $definition->getClass(), 'api_json', [
    'field_definition' => $definition,
    'resource_type' => $resource_type,
  ]);
}
