# Provenance and release status

Current release archives include the locked runtime dependency closure. The packer
prepares that closure with an integrity-checked `npm ci` in an isolated stage,
records each package's complete file-tree digest, and verifies the packed bytes
before returning the candidate checksum. Later verification binds that checksum
and checks the bundled identities, file digests and upstream notices. The generated
record is build evidence inside the archive, not a substitute for the trusted
candidate checksum. Example/spike installations, browser binaries and container
images remain outside this runtime bundle. See [third-party notices](../THIRD_PARTY_NOTICES.md)
for the locked dependencies and licenses. The milestone notes below retain the
history of earlier source-only distributions.

Issue #62's requirements-analysis skill, chat drafts, source/acceptance inventory
and delivery adapters are project-authored. Official Microsoft project-team,
membership, person-mention and comment documentation informed the new request and
markup shapes; [the workflow guide](requirements-analysis.md) links those contracts.
No upstream implementation or analysis skill is copied, bundled or required, and no
runtime dependency is added. The earlier external review integration was removed
before release; existing consumer artifacts are preserved without treating their
old approvals as authorization for the chat workflow.

The project license is [MIT](../LICENSE). On 2026-09-29 the owner confirmed the
necessary rights to release the supplied original material under MIT. This attestation
is recorded in [the provenance inventory](../scripts/provenance.json). The supplied
archive had no root license; the example consumer manifest still says UNLICENSED
because adopters choose their own application's license. That manifest does not
override the harness source license.

The original source is the supplied version 3.0.0 package. M1 sanitizes that material
and adds project-specific validation code. Protected recovery/accounting records are
excluded from publication; no original private incident is republished as research.

Issue #57 adds project-authored MySQL execution and synthetic proof fixtures.
Official MySQL documentation and mysql2 interfaces informed the adapter; no upstream
implementation was copied. The exact `mysql2` 3.24.5 dependency adds eight packages
with MIT/Apache-2.0 licenses; the runtime inventory then had 98 records. All eight
installed packages include full license files. Preserve these upstream notices
with installed dependencies. The pinned MySQL 8.4 development image is a separate
upstream distribution, not bundled or relicensed under the harness MIT license.

Release 3.6.0 updates and pins `@azure/identity` 4.14.0, `open` 11.0.4 and
`wsl-utils` 1.0.1 after fresh consumer validation exposed dependency drift.
The updated graph adds `is-in-ssh` 1.0.0 and `powershell-utils` 0.2.1, bringing
the runtime inventory to 100 records. These five distributions declare MIT;
retain their full license files with installed dependencies. No implementation
is copied into the harness source archive.

M2 relocates one owner-cleared skill and adds project-specific root/proof tooling.
Official Codex and Claude documentation informed native discovery and packaging;
no upstream implementation was copied. The local Claude test CLI and Python skill
validator dependencies are development tools in ignored storage, not bundled source
or dependencies of the published package. Their upstream licenses continue to apply.

M3 migrates the remaining owner-cleared skills and adds project-specific adoption,
configuration and local-source tools. No third-party implementation was copied and
no new runtime dependency was added. Legacy-source digests identify recognized
instructions for safe migration; they do not contain private historical values.

M4 adds project-specific fixed viability probes and an assessor. No third-party
implementation or official CLI skill is copied. The spike manifest and lockfile
install the CLI separately; [its three resolved dependencies](../scripts/cli-dependency-licenses.json)
retain Apache-2.0 licenses and upstream notices. The provenance check now audits 153
records across the example and spike locks. Container and browser distributions are
development tools only; their redistribution is outside this source-package audit.

M5 adds project-specific execution contracts and regression fixtures using Node
built-ins and existing project configuration/root validation. No third-party source
was copied, no runtime dependency was added, and the dependency notices are unchanged.

M6 adds project-authored browser integration and synthetic validation fixtures. It
reuses the exact separately installed M4 CLI graph as an optional browser runtime;
no upstream implementation or skill content is copied into project source. Required
Apache-2.0 dependency notices remain applicable and unchanged.

M7 adds project-authored API execution and synthetic HTTP fixtures using Node built-ins.
No third-party implementation was copied and no dependency was added. Required
dependency notices remain unchanged. The root lockfile's package metadata now matches
the package version; its dependency graph is unchanged.

M10 adds project-authored PostgreSQL execution and synthetic neutrality fixtures.
Official PostgreSQL and node-postgres documentation informed the native interface;
no upstream implementation was copied. The exact `pg` 8.23.1 dependency adds 14
MIT/ISC packages to the 73-package M8 root graph. The
[runtime inventory](../scripts/runtime-dependency-licenses.json) now covers 87
records; the three lockfile inventories together cover 240. All 14 new installed
packages carry their complete license notices, including the MIT sections in the
`pg-types` and `pgpass` READMEs. Preserve those notices with installed dependencies.
The pinned PostgreSQL development container is a separate upstream distribution,
not bundled or relicensed under the harness MIT license. See
[third-party notices](../THIRD_PARTY_NOTICES.md).

Linux GitHub CI configures the [Google-managed Docker Hub cache](https://docs.cloud.google.com/artifact-registry/docs/pull-cached-dockerhub-images)
for native fixtures to avoid anonymous Docker Hub pull limits. Container image
digests remain unchanged. The pinned PostgreSQL image was pulled from the cache
and verified to have the same manifest digest and image ID as the Docker Hub copy.
Cached pulls do not consume Docker Hub's pull quota; uncached images fall back to
Docker Hub. This configures only the disposable CI runner's Docker daemon.
CI pulls those public image pins before fixture creation so registry failures
are visible without exposing private fixture logs or generated credentials.
Those downloads use an isolated Docker client configuration with no stored login
and at most three bounded attempts per image. Native proof failures are not retried.

M11 adds project-authored semantic comparison, thin hook payload translation and
fixed native-host proof fixtures. Official OpenAI and Anthropic hook documentation
informed those adapters; no upstream source was copied and no dependency was added.
Native host executables, browser binaries and database containers remain separately
installed development tools with their own upstream terms and notices.

M12 adds project-authored optional ADO adapters and local synthetic contract fixtures.
The compatibility Steps parser/renderer is adapted from the owner-cleared supplied
harness. Official Microsoft REST documentation informed request shapes; no upstream
implementation was copied and no dependency or third-party notice changed. See
[the adapter guide](azure-devops.md) for the specific documentation references.

The ADO story retrieval follow-up is project-authored and reuses the M12 transport,
ownership checks and case reader. Official Microsoft link-type and work-item type
category documentation informed relation handling; no upstream implementation was
copied and no dependency was added.

M13 generation and M14 reporting changes are project-authored. Official Allure
documentation and the installed reporter/launcher interfaces informed M14 adapters;
no upstream implementation was copied. Existing separately installed Allure tools
remain Apache-2.0 dependencies with their original notices. No new root dependency
or redistribution of Allure, Java, browsers or database images is introduced.

M18 makes the M4 native CLI graph exact runtime dependencies, so a client's install of
the archive supplies the browser runtime: `@playwright/cli` 0.1.22 with Playwright and
Playwright Core 1.64.0-alpha-1790635538000, all Apache-2.0. It also pins the already
recorded `@js-joda/core` 6.1.0 (BSD-3-Clause), `tedious` 20.0.0 (MIT) and
`@azure/msal-browser` 5.23.0 (MIT), which npm otherwise re-resolved on a plain install.
M18 installed these packages from the registry. Current releases bundle their
validated runtime files and preserve upstream notices. At M18 the runtime inventory
reached 90 records, including the three CLI entries from the spike inventory. The spike keeps its own lock and inventory for its development tests.

Fresh consumer installs also pin the already-recorded `readable-stream` 4.7.0 (MIT).
This keeps npm from resolving a newer transitive version through `bl`; the runtime
inventory, dependency versions and integrity values remain unchanged.

AgenTeX (MIT) and Microsoft Playwright CLI (Apache-2.0) were inspected as references.
No upstream implementation was copied into M1. Exact research revisions are recorded
in [the provenance inventory](../scripts/provenance.json). Architectural ideas and links
do not change the licenses of dependencies or any future copied source.

Current lockfile entries are listed in the [runtime inventory](../scripts/runtime-dependency-licenses.json)
and the [example dependency inventory](../scripts/dependency-licenses.json).
The original M1 audit inspected 122 Windows packages and recorded declarations for
28 uninstalled optional platform packages. The Allure 3 follow-up installed and
inspected 131 added packages, removed the old Java CLI package, and retained every
surviving dependency version. It reviewed Python-2.0 and the Apache-2.0 alternative
of DOMPurify's dual license, and recorded missing bundled notices and README license
texts in [third-party notices](../THIRD_PARTY_NOTICES.md). New funding URLs are exact
reviewed upstream metadata, not broad privacy-scanner exemptions.
Example and report-tool implementations remain outside the runtime bundle.
Preserve upstream LICENSE and NOTICE files when redistributing additional
dependencies, and audit that additional distribution separately.

The dependency security refresh records Handlebars 4.7.10 and Tedious 20.3.8,
both MIT, from their published npm distributions. The root and example graphs
remove `sprintf-js`; the runtime inventory contains 99 records and the example
inventory contains 279. All surviving unrelated package versions remain unchanged.
The pinned artifact actions use the official upload 7.0.2 and download 8.0.2
releases, both declaring Node 24. No action implementation is copied or bundled.

Issue #243 updates mysql2 to 3.27.0 and Tedious to 20.6.0 (MIT) from the published
npm distributions to remediate [GHSA-f763-mv98-7rv9](https://github.com/advisories/GHSA-f763-mv98-7rv9)
and [GHSA-2mw9-3rwf-qwcg](https://github.com/advisories/GHSA-2mw9-3rwf-qwcg).
The required sql-escaper update is 1.10.6 (MIT); removed dependencies and exact
integrities are recorded in the runtime and example inventories. All unrelated
surviving versions are unchanged; upstream notices remain with the packages.
The disposable MySQL proof pins public authentication material obtained directly
from its own container, not the network; the runtime's TLS defaults are unchanged.

Issue #245 consumes the official Allure 3.34.1 npm distribution and compatible
patched reporting dependencies. The example inventory lists their precise
versions and integrity values, including the newly required PSF-2.0 declaration
for argparse 3.0.5. Allure report assets are not part of the Harness runtime;
Awesome's official static archive carries DOMPurify 3.5.0 and markdown-it 15.0.3
notices. The bundled browser modules are not modified by the Harness. Existing
separately owned project dependencies and historical reports remain consumer
property.

Before publication: recheck any new third-party source, retain required notices,
inspect the archive, resolve outstanding security remediation, and obtain explicit
publication authorization. The root package remains private; releases attach the validated
archive to a GitHub release, following [the release guide](RELEASING.md). MIT licensing is not
authorization to create a public repository, push, publish or release this package.
