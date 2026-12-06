<?php

/**
 * @file
 * What the revision log says about who asked for a change request.
 *
 * The suggester is the pull request's author as GitHub reports it, passed by
 * the workflow, never anything the request document says about itself. Both
 * values are checked against GitHub's own formats, because they end up in
 * Drupal's revision log, and anything else is left out.
 */

declare(strict_types=1);

namespace DecipheredDevTools;

/**
 * Gives the revision log message for an applied change request.
 *
 * @param string $suggested_by
 *   The GitHub login of whoever suggested it, or an empty string.
 * @param string $pull_request
 *   The pull request's number, or an empty string.
 *
 * @return string
 *   Such as "Suggested by @someone in #12."
 */
function change_request_log(string $suggested_by, string $pull_request): string {
  if (!preg_match('/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38})$/', $suggested_by)) {
    $suggested_by = '';
  }
  if (!preg_match('/^[1-9][0-9]{0,9}$/', $pull_request)) {
    $pull_request = '';
  }
  $where = $pull_request !== '' ? ' in #' . $pull_request : '';
  return $suggested_by !== ''
    ? 'Suggested by @' . $suggested_by . $where . '.'
    : 'Applied from a change request' . $where . '.';
}
