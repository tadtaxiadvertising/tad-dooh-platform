# Isolated player image build evidence

This rehearsal connects a reviewed source checkout to an observed local Docker
build. It uses the canonical Dockerfile.player, an archive of the exact Git
commit, fixture public build configuration and a source compatibility preflight.
It neither publishes nor deploys an image. It never starts the container.

The JSON receipt records the commit, local image ID, and SHA-256 of a sorted
manifest of relative static file paths, byte lengths and file content hashes.
The receipt contains only aggregate sizes/counts and hashes, not file contents
or environment variables. OCI labels corroborate the observed build but are not
a cryptographic attestation. Local image ID is not a registry manifest digest.
The fixture build cannot be promoted to production. Health is a static liveness
file, not proof of playback, authorization or API availability.

For a real candidate, require an approved credential-free build from the exact
revision, immutable registry digest bound to provenance, matching reviewed
configuration and artifacts, same-SHA executed CI, a compatibility preflight,
and staging/physical-tablet canary evidence. Base image tags in the existing
Dockerfile are not digest-pinned; this rehearsal does not establish reproducible
builds. Never infer deployment from a Git merge or a Docker CI success.

Keep the release hold; this workflow is branch-only and uses read-only GitHub
permissions. It does not alter API image publication or required CI gates.
See [storage recovery](player-pop-storage-recovery.md).
