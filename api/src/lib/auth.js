'use strict';

/**
 * Static Web Apps signs users in (GitHub / Microsoft) and passes the identity to
 * the managed API in the x-ms-client-principal header (base64 JSON).
 * The browser cannot forge it: SWA sets it on every proxied /api request.
 */
function getPrincipal(request) {
  const header = request.headers.get('x-ms-client-principal');
  if (!header) return null;
  try {
    const principal = JSON.parse(Buffer.from(header, 'base64').toString('utf8'));
    return principal && principal.userId ? principal : null;
  } catch {
    return null;
  }
}

function allowedUsers() {
  return (process.env.ALLOWED_USERS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

function isAllowed(principal) {
  return allowedUsers().includes(String(principal.userDetails || '').toLowerCase());
}

/**
 * Returns { user } for an allowed, signed-in user, or { response } to send back.
 * Only logins in ALLOWED_USERS may use the AI services, so strangers can't burn
 * through the free monthly allowance.
 */
function requireUser(request) {
  const principal = getPrincipal(request);
  if (!principal) {
    return { response: { status: 401, jsonBody: { error: 'Please sign in first.' } } };
  }
  if (!isAllowed(principal)) {
    return {
      response: {
        status: 403,
        jsonBody: {
          error: 'not_allowed',
          userDetails: principal.userDetails,
          identityProvider: principal.identityProvider,
        },
      },
    };
  }
  return { user: principal };
}

module.exports = { getPrincipal, isAllowed, requireUser };
