# Disconnecting Gmail: dashboard visibility

The existing Gmail disconnect action deletes the mailbox account row and its
foreign key changes imported messages' `email_account_id` to null. The
dashboard previously counted and returned these orphaned messages.

This change hides unlinked Gmail messages consistently in message lists,
conversations, Gmail threads/detail and summary counts. The attachment endpoint
also validates the Gmail provider, same workspace and active account. A mailbox
that still exists but needs reconnection remains visible. Other communication
channels are unaffected. The Gmail-specific disconnect action can only remove
a Gmail mailbox, then attempts provider token revocation. No original Gmail
messages or stored database message rows are permanently deleted.

Dashboard tasks and meetings linked to now-hidden messages are also hidden.
Independent tasks and meetings and standalone contacts remain visible. Contacts
with only hidden history, no visible activity and no phone are suppressed from
the client list and count. There is no cancellation of external calendar events
or deletion of independently maintained records. Legacy Gmail history without
a reliable mailbox identifier is intentionally hidden rather than attributed
to an arbitrary new account.

A reconnect is not an automatic restore of hidden history: old orphaned
messages cannot safely be attributed to the reconnecting mailbox. The production
database still has a legacy global message uniqueness constraint on channel and
external ID, which can block re-import when a new mailbox row gets a different
identifier. Resolving this requires a separately reviewed mailbox-lifecycle and
tenant uniqueness migration (including safe handling of disconnected accounts);
this hotfix deliberately does not remove constraints, auto-relink historical
mail or run a migration.

Validation: query predicate fixture exercises retained orphan rows, linked active
and reconnect-needed accounts, cross-workspace/mismatched provider IDs, WhatsApp,
independent tasks/meetings and standalone contacts. A route test verifies only
Gmail records can be unlinked. Local tests are not a live deployment verification.
