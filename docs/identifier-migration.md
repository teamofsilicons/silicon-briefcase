# Account identifiers

The public identifier cutover is complete. New installations run the normal forward
migrations with `briefcase-migrate`. Do not replay historical identity conversions.

Store the immutable Accounts UUID for ownership. Resolve public `c:` and `si:` names at
the boundary. A reused name must never move a drive to another account. Keep historical
path aliases for old links. See [Accounts](accounts.md) and [the cutover record](migration/cutover.md).
