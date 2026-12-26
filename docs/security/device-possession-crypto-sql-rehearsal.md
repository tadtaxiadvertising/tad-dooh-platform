# Device possession crypto-to-SQL bridge rehearsal

Disposable integration experiment after #1085 and #1087. Executes the actual
existing TypeScript P-256 verifier against a Web Crypto signature, reconstructs
the challenge from immutable SQL approval/challenge rows and synthetic
server-retained nonce/issue time, checks its transcript digest, and invokes
the existing atomic consumption contract using psql literal variables.
A malformed signature (even with a supplied verified flag), wrong nonce and
different key must not mutate generation, receipt or challenge. The first
verified call commits once; replay returns acknowledgement only; lifecycle
revocation denies further use.

This is an isolated script using the privileged fixture principal, not a
production API or a hardened database adapter. The actor/entity and first-key
approval are synthetic. The actual signed challenge excludes request ID;
the unique immutable challenge-to-request association and transcript-bound
approval provide the fixture binding. In production the challenge material
must be durable across process restarts; authorization and live session
checks must be enforced at the actual mutation boundary. The SQL wrapper
does not verify signatures independently, so its execute permission cannot
be given to an untrusted caller or alternate writer. Real role grants, global
lock ordering, session/actor authority, initial trust ceremony, Android
validation, issuance/recovery policy and operational cutover remain gates.

No production database, keys, credentials, grants, schema or API changes.
No token issuance and no changes to player storage or financial processing.
