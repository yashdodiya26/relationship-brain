'use strict';

const { randomBytes, createHash } = require('node:crypto');

const TTL_MS = 24 * 60 * 60 * 1000;

function hashToken(token) {
  if (typeof token !== 'string' || !/^[a-f0-9]{64}$/.test(token)) {
    throw new TypeError('Invalid invitation token');
  }
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

function createInvitationToken() {
  const token = randomBytes(32).toString('hex');
  return {
    token,
    tokenHash: hashToken(token),
    expiresAt: new Date(Date.now() + TTL_MS)
  };
}

// Persist only tokenHash and expiresAt. Never log the raw token.
// Redemption must atomically check expiry, revocation, email and unused status.
module.exports = { createInvitationToken, hashToken, TTL_MS };
