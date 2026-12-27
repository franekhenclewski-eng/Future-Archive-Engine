# Dependencies

Policy:
- **free only;**
- **licences, lockfile sources, integrity and install scripts checked in CI;**
- **exact lockfile;**
- **no dependency without a reason** (each direct dependency has a purpose below and a line in
  [TECH_STACK.md](TECH_STACK.md));
- upgrades are deliberate, one at a time, and reversible.

## What is pinned and why

| Item | Pin | Why |
|---|---|---|
| `package-lock.json` | committed, `npm ci` everywhere | reproducible installs; CI and `scripts/setup.sh` never resolve new versions |
| `playwright` | exact `1.63.0` | must match the Chromium pre-installed in cloud sessions (`/opt/pw-browsers`) |
| `prettier` | exact | formatting must not change between machines |
| `jolt-physics` | exact `1.1.2`, `optionalDependencies` | the optional Jolt solver adapter (`src/engines/physics/adapters/jolt.ts`); its fingerprints carry this version. Optional because nothing but an explicit `--solver jolt` / `joltAdapter` loads it (dynamic import): `npm ci --omit=optional` keeps every Rapier path working at run time, and the 46.8 MB package is not needed by any production stage. Such an install is not a development checkout: `npm run typecheck` then fails with TS2307 (`jolt-physics/wasm-compat` not found, in `src/engines/physics/adapters/jolt.ts`) and `tests/physics-jolt.test.ts` fails. Licence: MIT, read from the package's own `LICENSE` and `package.json` and from the SPDX header of every shipped bundle. The WebAssembly it ships also contains: Jolt Physics (C++, MIT, verified at the pinned upstream commit); the Emscripten runtime (MIT and University of Illinois/NCSA); musl (MIT); libc++ and libc++abi (Apache-2.0 WITH LLVM-exception). The package ships only the binding's licence file. All are permissive; there is no GPL, AGPL, non-commercial or paid term ([TECHNOLOGY_AUDIT.md](physics/TECHNOLOGY_AUDIT.md#part-vi-re-evaluation-jolt-physics)). Decision: Section 6.4, outcome 1. Jolt is adopted through an isolated, opt-in adapter; Rapier stays the default, and Jolt is not a production solver ([ADR-034](physics/adr/ADR-034-jolt-adoption.md), [JOLT_ADAPTER.md](physics/JOLT_ADAPTER.md)) |
| `overrides.sharp` | `0.35.6` | `@huggingface/transformers` 3.8 asks for `^0.34`, which has libvips/libheif/librsvg CVEs (npm audit, high). We never decode images through it. Kokoro + Whisper verified with the override (`tests/voice.test.ts`, models cached). |
| `overrides.tar` | `8.1.2` | `onnxruntime-node` asks for `^7`, which has symlink-escape and PAX-header CVEs (npm audit, high). Install and ONNX inference verified with the override. |
| `.npmrc` `onnxruntime-node-install-cuda=skip` | — | CPU only; avoids a CUDA download during install. The only setting the dependency gate accepts there (`NPMRC_SETTINGS`, below) |
| Node | ≥ 22.12 (`engines`; CI: 22) | ESM, `fetch`, `NODE_USE_ENV_PROXY` |
| npm for the signature gate's second pass | exact `11.21.3`, sha512 integrity committed (`PINNED_NPM` in `scripts/lib/audit-signatures.mjs`) | runs only when npm 10's `npm audit signatures` fails on the stale attestation response of npm/cli#10300 (see "Registry signature gate" below); a CI and verify tool, not a dependency: not in `package.json` or the lock |
| ffmpeg | 6.1 (Ubuntu 24.04) | needs libx264, libass, flite, rubberband, ebur128 — checked by `scripts/setup.sh` |

`npm audit` after the overrides: **0 vulnerabilities**.

## Upgrades deliberately not taken (as of this release)

| Package | Locked | Latest | Decision |
|---|---|---|---|
| `typescript` | 5.9.3 | 7.1.2 | Hold. A new major (native compiler); adopt in a dedicated change with a full check. 7.0.2 (pull request 12, declined) fails the typecheck (`contact4.ts` TS7022); 7.1.2 typechecks, the full check was not run with it. |
| `opentype.js` | 1.3.4 | 2.0.2 | Hold. A major release; caption layout depends on its metrics. Adopt only with a test that compares caption layout boxes before and after. 2.0.2 (pull request 13, declined): `loadSync` returns undefined (7 tests fail), font names moved, and the new kerning narrows Inter by up to 3.3 %. |
| `playwright` | 1.63.0 | 1.66.1 | Hold. It must match the pre-installed Chromium. 1.66.0 (pull request 11) needs Chromium revision 1259 and 1.66.1 revision 1260; cloud sessions have 1243. `scripts/setup.sh` downloads a missing build (`npx playwright install chromium` ignores `PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD`; for 1.66.0, 15 s and about 720 MB in a cloud session, and the browser then launched), but a session that runs `npm ci` without it fails at the browser launch while the check stays green, and every render would move to Chromium 160 (161 with 1.66.1), which no render comparison has checked: from 158.0.8127.36 in a cloud session, whose image holds that build in the place of revision 1243, and from 153.0.8010.12 in CI, which downloads Playwright 1.63.0's own revision 1243. |
| `@types/node` | 22.x | 26.6.12 | Hold. The types follow the Node version we run (22). 26.6.12 (pull request 14, declined) typechecks but admits APIs Node 22 lacks (`URLPattern`: compiles, then a ReferenceError). |

## Upgrade procedure

1. Use a branch. Upgrade **one** package: `npm install <pkg>@<version>`. Use `--save-exact` for pinned ones.
2. Run `npm run check`, then `npm run deps:report -- --write` (it fails CI if this file is stale). A package that
   bundles dependencies (`bundleDependencies`) fails the check until its bundle is reviewed and recorded in `BUNDLES`
   (`scripts/lib/deps-checks.mjs`): its `integrity`, its `bundleDependencies`, and the `inBundle` entries npm writes
   for it. Those entries must be exactly the packages in the tarball's `node_modules`: npm fetches any other package
   there from the registry, with no hash from the lock, even when the lock leaves it out, so a bundle with such a
   package (npm writes it as `extraneous`) cannot be recorded. Review the bundled packages like any other, install
   scripts included: npm reads them from the tarball, not from the lock's `hasInstallScript`.
3. With network, check the new tree: `npm audit --omit=dev --audit-level=high` (fails on a high or critical advisory
   in a runtime dependency) and `node scripts/audit-signatures.mjs` (`npm audit signatures`: verifies the registry
   signatures of the installed packages, and their provenance attestations where published; see "Registry signature
   gate" below). CI runs both too, in the `static-and-unit` job of `.github/workflows/ci.yml`, after `npm ci`.
4. If the package touches pixels or sound, check that output is unchanged where it must be:
   - three, vite → `npx tsx src/cli/lookdev.ts <id> preview S05:1.8`;
   - opentype.js, ffmpeg → `--quality draft` production plus QC;
   - kokoro-js, transformers → `tests/voice.test.ts` with models cached.
   Compare against the previous stills or report.
5. Bump the `version` of the affected engine (`src/engines/*/manifest.ts`) if its output changes. Add a CHANGELOG
   line.
6. Commit only `package.json`, `package-lock.json`, this file and code changes.

## Registry signature gate

`node scripts/audit-signatures.mjs` checks that every installed package carries a valid registry signature, and a
valid provenance attestation where one is published. CI runs it in `static-and-unit` after
`npm audit --omit=dev --audit-level=high`; `npm run verify` runs it as F11 ([TESTING.md](TESTING.md)). The rules are
pure functions in `scripts/lib/audit-signatures.mjs`, tested offline in `tests/audit-signatures.test.ts`.

1. **First pass:** `npm audit signatures` with the project's npm, as before. Exit 0 is the verdict, and nothing else
   runs. The output is npm's own.
2. **When a second pass runs:** only when the first pass's npm error lines are exactly `code EMISSINGSIGNATUREKEY` and
   `<name>@<version> has attestations but no corresponding public key(s) can be found` (npm's log-path line
   allowed). That is npm/cli#10300: some edges of registry.npmjs.org keep a cached attestation response
   (`/-/npm/v1/attestations/<name>@<version>`, cached for a year) that holds only the keyless SLSA provenance, without
   the keyed publish attestation. npm 10 (npm 10.9.9 bundles pacote 19.0.2) requires a registry key for any
   attestation response, so it throws and aborts the whole audit: the packages after it are not checked. CI hit it on
   2026-12-20 for `tar@8.1.2`, while another run of the same tree passed (112 signatures, 37 attestations). Every
   other failure keeps the first pass's verdict and exit code, with no second pass: an invalid registry signature
   (`EINTEGRITYSIGNATURE`) or attestation (`EATTESTATIONVERIFY`), a missing signature, a registry key missing for a
   registry signature or for a keyed attestation (the same code with another message), an unreachable registry, a
   second error line.
3. **Second pass:** npm 11.21.3, pinned in `PINNED_NPM` (version, registry tarball, sha512 integrity), like the
   checksum-pinned gitleaks of the `secret-scan` job. The script downloads the tarball, compares its sha512 with the
   committed value before anything is unpacked, unpacks it into a new temporary directory with `tar`, and runs
   `node <dir>/package/bin/npm-cli.js audit signatures --cache=<dir>/cache` with the current node in the repository;
   the directory is removed afterwards. No `npx`, no global install. Its bundled pacote 21.5.2 has npm/pacote#454
   (in npm 11.11.0 and later): it throws `EMISSINGSIGNATUREKEY` only for a keyed attestation with no registry key,
   verifies a keyless one through Sigstore (the bundle's certificate and transparency-log entry, and its subject
   against the package's integrity), and still requires a valid keyed registry signature for every package (a
   package without one is reported missing, exit 1). The second pass is the verdict, and it passes only on exit 0
   with as many verified registry signatures as audited packages. A pin that is not sound, a failed download, a
   checksum mismatch, a tarball that is not npm 11.21.3, a failed unpack, and an unreachable registry in the second
   pass all fail (fail closed), with the reason in the verdict line.

The log: the script's own lines start with `[audit-signatures]`. After a second pass it says
`[audit-signatures] first pass: … failed with EMISSINGSIGNATUREKEY for <name>@<version>`, names npm/cli#10300 as the
known cause and what the second pass runs, shows the pinned npm's own report, and ends with
`[audit-signatures] verdict: pass: npm 11.21.3 re-verified every package: audited N packages, N verified registry
signatures, M verified attestations (…)` (or `verdict: fail: <reason>`). Behind a proxy that node's `fetch` must be
told about, set `NODE_USE_ENV_PROXY=1` (CI sets it).

Exact scope of the fallback: it changes which npm reads the attestation responses. npm 11 audits the whole tree again
with a fresh cache, registry signatures included, and differs from npm 10 in one rule, for every package of that pass
and not only the one npm 10 named: an attestation response that holds only keyless provenance is accepted once
Sigstore verifies it (its certificate, its subject name and its sha512 digest), so a missing keyed publish attestation
is no longer required. A keyed attestation that is present must still match a registry key. The same installed
tree is audited against the same registry with the same configuration (user, global and project npmrc; npm 11 only
warns that the project's `onnxruntime-node-install-cuda` is a setting it does not know), and every registry signature
is still required. It does not move the audit to another host: re-running against `--registry=https://registry.npmjs.com/`
was rejected, because it audited 16 packages instead of 112 (packages resolved from registry.npmjs.org are not
audited against another host), which would quietly narrow the gate.

Testing it: `FAE_AUDIT_SIGNATURES_FORCE_FALLBACK=1 node scripts/audit-signatures.mjs` replaces the result of a first
pass that passed with the `EMISSINGSIGNATUREKEY` failure captured in CI, marked simulated, so the second pass runs.
A forced run passes only when both passes pass, a first pass that failed keeps its own verdict, and any value other
than `1` or `0` fails. It cannot skip a pass. On this tree on 2026-12-20: the first pass audited 112 packages (112
registry signatures, 37 attestations, about 6 s); a forced second pass with npm 11.21.3 gave the same counts (about
18 s in all, download included); with one character of the integrity changed it failed closed ("does not match the
committed integrity", nothing unpacked or run).

When to remove it: once the project's npm is 11.11.0 or later (the npm that `actions/setup-node` brings for Node 22,
or one the project pins), or once npm/cli#10300 is fixed upstream. How to tell: `static-and-unit` logs no longer show a
`[audit-signatures] first pass: … failed with EMISSINGSIGNATUREKEY` line across several weeks of runs, or the job's
`npm --version` is 11.11.0 or later. Then put `npm audit signatures` back in `ci.yml` and in F11, and remove the
script, its library, its test and the pin.

## Rollback

- **A whole upgrade:** `git revert <commit>`, then `npm ci`. The lockfile restores the exact previous tree.
- **One package, quickly:** `npm install <pkg>@<previous-version> --save-exact`, then `npm run check`.
- **An override:** remove it from `overrides` in package.json, then `npm install` and `npm audit`. Report why the
  override was removed.
- Render caches follow the runtime bundle hash. A rollback of three or vite rebuilds the bundle, and re-renders
  shots only if the built bundle actually differs.

## Licence allow-list

`scripts/lib/deps-checks.mjs` holds the allow-list (`ALLOWED`, read by `scripts/deps-report.mjs`):
- MIT, Apache-2.0, ISC, BSD-2/3-Clause, 0BSD, BlueOak-1.0.0, CC0-1.0, Unlicense, Python-2.0;
- MPL-2.0 (dev tooling, unmodified);
- LGPL-3.0-or-later (libvips binaries of `sharp`, dynamically linked, unmodified).

The dependency gate (`node scripts/deps-report.mjs --check`) fails on anything else, including `UNKNOWN`.

## What `node scripts/deps-report.mjs --check` verifies, and what it does not

It reads only `package.json`, `package-lock.json`, the project `.npmrc`, the names in the repository root and this
file, offline (npm's arborist, as it loads the lock, also looks for `npm-shrinkwrap.json` and `yarn.lock` and reads
them when they exist; an `npm-shrinkwrap.json` fails the check, below), and needs no `node_modules`: it runs before
`npm ci`, so a lock that breaks a rule fails before any install script runs. Besides its own rules it loads the lock
with the arborist of the npm that installs it: `@npmcli/arborist` and `npm-package-arg` from the npm that runs the
check (`npm_execpath`, else the npm that ships with node), never from the project or its `node_modules` (the loader
refuses those, links followed). Run it with plain node, never through `npm run` (below):
`node scripts/deps-report.mjs --check`. It then judges the lock with the npm that ships with that node;
`npm_execpath` set to another npm's `bin/npm-cli.js` makes it use that one. These are npm's internal modules: an npm
that moves or changes them makes the check fail until the gate is updated (docs/TECH_STACK.md). The rules are in
`scripts/lib/deps-checks.mjs` and tested in `tests/deps-report.test.ts`.

The order is always the gate, then `npm ci`, then `npm run check`, because `npm ci` runs the install scripts of
the lock it is given:
- CI runs `node scripts/deps-report.mjs --check` as a step before `npm ci` (`static-and-unit` and `unit-heavy` in
  `.github/workflows/ci.yml`; the other jobs that install wait for them);
- `scripts/setup.sh` runs `node scripts/deps-report.mjs --check-lock` before its `npm ci` and stops when it fails.
  `--check-lock` is the same check without the last rule below, the generated part of this file: a stale document
  must not stop a session, and that rule protects no install;
- by hand, on a branch whose lock someone else wrote (a Dependabot branch, for example): run
  `node scripts/deps-report.mjs --check-lock` before `npm ci`, never after it.

Always with plain node, never through `npm run`: npm applies the project `.npmrc` to `npm run`, so the gate could not
vouch for that file there. With `script-shell=/bin/true` in it, npm 10.9.9 `npm run -s deps:report -- --check-lock`
ran that shell in place of the gate, printed nothing and exited 0, and `node-options` loads code into the gate's own
process. node reads no `.npmrc`, and the gate reports every setting there that is not reviewed (below). That protects
only a gate that npm did not start: `npm run verify` starts its step Q1 with node, but npm applies the `.npmrc` to
`npm run verify` itself, and its `node-options` reach Q1 (a preload there made the gate exit 0 with no output). On a
branch whose `.npmrc` changed, run `node scripts/deps-report.mjs --check` directly.

The gate is the checked-out branch's own code. It says nothing about a branch that also changes
`scripts/deps-report.mjs`, `scripts/lib/deps-checks.mjs` or the step that runs it (`.github/workflows/ci.yml`,
`scripts/setup.sh`): read those changes first. An option the script does not know is an error (exit 2), so a
mistyped mode does not pass for a check.

`--check` fails when:
- a locked package's `license` does not satisfy the licence allow-list. The field is read as an SPDX expression:
  parentheses group, `AND` binds tighter than `OR`, an `OR` needs one allowed branch and an `AND` every part (so
  `GPL-3.0-only AND (MIT OR Apache-2.0)` fails); `<id> WITH <exception>` counts only if that whole term is on the
  list; anything that does not parse fails (a missing licence, `SEE LICENSE IN …`, lower-case operators).
  Identifiers match in any case (`mit` is MIT, as SPDX says); deprecated identifiers and the `+` suffix are not
  mapped to current ones, so `LGPL-3.0+` fails unless listed as written;
- `package.json` or `package-lock.json` cannot be read as a JSON object, the lock has no `packages` object, or the
  project `.npmrc` cannot be read: the check fails with one line that names the file (exit 1), not a stack trace;
- the lock is not `lockfileVersion` 2 or 3 (for an older or missing version npm does not go by the
  `hasInstallScript` flags: it reads every installed package's own scripts and runs them), or its root entry is
  missing or not an object (npm writes one for the root project);
- an entry is a link (`link`: a workspace or a local folder). Nothing here is installed from outside the registry;
- an entry's key is not a `node_modules/…` path of package names, its `name` (an npm alias) is not a package name,
  or its `version` is not an exact semver version. The registry URL below is built from them, so this keeps `.`
  and `..` segments out of it;
- an entry has no `integrity`, or one that is not a single complete `sha512-…` hash;
- an entry has no `resolved`, or one that is not exactly the `https://registry.npmjs.org/` tarball of its own package
  and version. Git, tarball-URL and `file:` packages therefore fail, and so do locks written with
  `omit-lockfile-registry-resolved`. One exception, as npm writes them: a bundled dependency (`inBundle`) may have
  neither `integrity` nor `resolved` when its bundle is reviewed, that is when the package that bundles it matches
  its record in `BUNDLES` (`scripts/lib/deps-checks.mjs`: version, `integrity`, and `bundleDependencies` with the
  same package names) and the record lists the entry's path and version. npm then takes the entry from that
  package's tarball, which the recorded integrity pins. npm decides by itself what is bundled: it bundles a package
  only when `bundleDependencies` is an array that includes its name (a nested array bundles nothing, so it matches no
  record), and it may fetch any other `inBundle` entry from the registry with no hash from the lock, so such an entry
  is reported and checked like any other. The lock bundles nothing today, so `BUNDLES` is empty;
- an entry with `hasInstallScript` (bundled ones included) is not on the install-script allow-list
  (`INSTALL_SCRIPTS`: `esbuild`, `fsevents`, `onnxruntime-node`, `protobufjs`), by the package's real name (an npm
  alias's `name`). The generated table at the end lists the packages in the lock that have one;
- an entry carries a field that npm 10 and 11 do not write for a package under `node_modules` (`LOCK_ENTRY_FIELDS`:
  the fields of arborist's `metaFromNode`, `libc` included, which npm 11.11 and later write and npm 10 reads only in
  its platform check, like `os` and `cpu`). npm reads an entry as the package's own manifest: npm 10.9.9 `npm ci` ran
  a `scripts.postinstall` that only the lock carried, for a package with no install script of its own and no
  `hasInstallScript` flag. `devDependencies` is accepted only on the root entry (npm writes it only for the root and
  workspace folders). npm 12 adds `patched`, `packageExtensionsApplied` and `npmExtensionApplied`: they fail until
  they are reviewed;
- a flag (`optional`, `dev`, `devOptional`, `peer`, `extraneous`, `inBundle`, `hasShrinkwrap`, `hasInstallScript`,
  `link`) has another value than `true`. npm writes only `true` and reads any value by its truthiness, so
  `"optional": "false"` makes an entry optional. Every rule here reads a flag the same way;
- an entry's dependency maps (`dependencies`, `optionalDependencies`, `peerDependencies`, `acceptDependencies`, and
  `devDependencies` on the root entry) are not objects of strings, its `peerDependenciesMeta` is not an object of
  objects, or its `bundleDependencies` is neither `true` nor an array of package names, the root entry included. npm
  reads other shapes too: it makes a dependency of each item of an array or a string, named by its index;
- a dependency spec is not a registry spec: in an entry's or the root entry's dependency maps, in `package.json`'s
  `dependencies`, `devDependencies`, `optionalDependencies` and `peerDependencies`, and in its `overrides`
  (`registrySpec` and `projectProblems`). A registry spec is a semver version, range or dist-tag with no `:`, `/`,
  `\`, `#` or `@` that does not start with `.` and does not end in `.tgz`, `.tar.gz` or `.tar` in any case (npm
  installs `1.0.0-x.tgz` as a local tarball), or `npm:<package name>` with an optional `@<such a spec>`. Anything else
  is a URL, a git repository or a path, and npm installs it from there whenever the locked package does not satisfy
  it: npm 10.9.9 `npm ci` installed a URL named in one entry's `dependencies` in place of the gate-checked registry
  entry of the same name and version, and ran its install script. An `overrides` value may also be `$<name>`, a
  reference to one of package.json's dependencies. An `overrides` key is a package name with an optional registry
  spec: npm uses the key's own spec as the override when the key's object gives no `"."` value, and npm 10.9.9
  installed such a key's URL in place of a dependency on a dist-tag;
- an entry has `hasShrinkwrap`: npm installs that package's dependencies from the npm-shrinkwrap.json inside its
  tarball and ignores the lock's entries below it. npm 10.9.9 `npm ci` installed the URL tarball such a shrinkwrap
  named, and ran its install script, whether the lock listed a clean entry in its place or none;
- an entry declares a bundle (`bundleDependencies` is `true` or an array that is not empty) and does not match its
  `BUNDLES` record, whether or not the lock lists the bundled entries: npm unpacks the bundle with the entry's
  tarball either way. npm 10.9.9 `npm ci` unpacked such a bundle, for a lock with no `inBundle` entry, and ran its
  install script. `true` matches no record, so it always fails;
- an `npm-shrinkwrap.json` sits next to `package.json`, in any letter case: npm installs from it in place of
  `package-lock.json`;
- the project `.npmrc` has a line that is neither a comment, a blank line nor a reviewed setting written plainly as
  `key=value` (`NPMRC_SETTINGS` in `scripts/lib/deps-checks.mjs`: `onnxruntime-node-install-cuda=skip`). Lines are
  split and comments recognised as npm's own ini parser does; a section, a quoted value, an inline comment or a
  `${VAR}` fails. npm applies that file to `npm ci` and `npm run`, and many settings change what this check vouches
  for: with `registry=http://127.0.0.1:9/` there, npm 10.9.9 `npm ci` fetched the lock's `https://registry.npmjs.org/`
  tarball from 127.0.0.1:9 (npm's default `replace-registry-host=npmjs` rewrites that host to the configured
  registry); `https-proxy`, `strict-ssl` and `cafile` hand the downloads to another server; `${VAR}` sends an
  environment variable wherever the setting goes; `script-shell` and `node-options` replace or load code into every
  script npm runs. It is a list of reviewed settings, not of dangerous ones: a setting it does not name fails until it
  is reviewed and added;
- an entry is marked `optional` although the root reaches it through dependencies that are not optional. The rule
  reads the lock's dependency maps as npm 10 does (the indexes of an array or a string as names, a truthy
  `peerDependenciesMeta` `optional` as an optional peer) and resolves each name to the nearest copy, from the entry
  outwards. npm trusts the lock's flags while the lock's root entry matches `package.json`. When an entry marked
  optional fails to install (another platform, a failed download), npm removes everything up to the first optional
  dependency: npm 10.9.9 `npm ci` removed the whole project directory. The rule assumes `legacy-peer-deps` is off, as
  in this repository's `.npmrc`: with it on, npm builds no peer dependencies and may write a peer as optional, which
  this rule then reports;
- npm's own view differs from the lock (`npmLockProblems`). npm loads the lock offline (`loadVirtual`, with npm's
  defaults: the repository's `.npmrc` plays no part) and computes each package's dependency flags (`dev`, `optional`,
  `devOptional`, `peer`, `extraneous`) as it would write them; the check fails when the lock's flags, read as npm
  reads them, differ. npm trusts those flags: an `optional` lie made npm 10.9.9 `npm ci` remove the project, and a
  `dev` lie makes `npm ci --omit=dev` skip a runtime package and `npm audit --omit=dev` ignore its advisories. It
  also fails on every dependency npm reports an error for (missing, a copy that does not satisfy the spec, a peer that
  resolves to its dependent's own nested copy), except a missing optional one: `npm ci` resolves such a dependency
  again, outside the lock, and may move to another copy or prune the copies the lock lists while keeping their flags.
  npm 10.9.9 `npm ci` removed the project for a lock whose peer resolved to a nested copy while the outer copy, which
  npm moved the dependency to, was marked optional; the pure rules saw only the nested copy. When a bundle or a
  package's own npm-shrinkwrap.json provides a dependency, the message says so. npm writes a peer dependency that the
  locked copy does not satisfy itself, with its default settings, when it overrides a peer conflict
  (`npm warn ERESOLVE overriding peer dependency`, exit 0): npm 10.9.9 did so for a package whose peer `p@^1` met the
  root's `p@^2`. The check rejects that lock too, since `npm ci` resolves the peer again, and the message names the
  way out: settle the conflict in `package.json`, with an `overrides` entry (`{"y": {"p": "$p"}}` there, after which
  npm wrote the lock without the warning and the check passed) or versions that satisfy the peer, and write the lock
  again;
- npm cannot load the lock, or npm's own modules cannot be loaded (another npm layout, or no npm next to node and no
  `npm_execpath`): the check fails closed;
- the generated part of this file is out of date.

It does not check:
- known vulnerabilities: `npm audit` (CI, and upgrade procedure step 3);
- registry signatures and provenance: `node scripts/audit-signatures.mjs` (`npm audit signatures`; CI, `npm run verify`
  F11 and step 3; "Registry signature gate" above);
- that a downloaded tarball matches its `integrity`: `npm ci` does that when it installs. A bundled dependency is
  covered only by the integrity of the package that bundles it, which its `BUNDLES` record pins;
- the dependency maps of a reviewed bundle's entries. When npm does not install the bundler (an optional dependency
  for another platform, for example), it decides what is bundled from those maps, and it fetches a recorded entry
  they no longer reach from the registry with no hash from the lock. npm 10.9.9 then removed the fetched files with
  the skipped bundler;
- that a declared licence is true, that a package ships its licence or notice text, or that it bundles code under
  another licence (the compiled eSpeak NG, GPL-3.0, inside `phonemizer`:
  [CROSS_STAGE_DEPENDENCIES.md](resources/CROSS_STAGE_DEPENDENCIES.md));
- what an install script does, or whether a package has one: it trusts the `hasInstallScript` flag npm writes into
  the lock and does not open the packages (a `scripts` field in the lock itself fails, above). npm also builds a
  package that ships a `binding.gyp` with node-gyp without that flag. Review lockfile diffs;
- what a tarball holds besides the package: the check opens none. A tarball can ship files under its own
  `node_modules` with no `bundleDependencies`, and npm unpacks them with the package: they are on disk whether or not
  the lock has an entry at that path. Where the lock nested a registry entry at that path, npm 10.9.9 `npm ci` left
  the shipped copy there in 3 of 3 runs (with or without an `inBundle` flag on the entry), and when that entry had
  `hasInstallScript`, npm ran the shipped copy's install script (3 of 3 runs). So the code under a package's folder is
  whatever its tarball holds, pinned only by that package's `integrity`, and the install-script allow-list, which goes
  by the entry's name, does not cover a copy of an allow-listed package that another package ships. This needs no
  registry compromise, only a newly published package: anyone can publish one whose tarball ships such a copy, and a
  new dependency or an upgrade brings it into a lock that passes the check. A new package in a lockfile diff needs the
  same review as an install script;
- that the lock's dependency maps, `bin`, `os`, `cpu`, `libc` and `engines` match the packages' own `package.json`
  files. npm reads each entry as the package's manifest, so the lock decides which registry dependencies, bin links
  and platforms npm goes by (a registry spec that the locked package does not satisfy is reported, above);
- `bin` names: a locked package can claim another package's bin name, or `node`, `npm` or `npx`, in
  `node_modules/.bin`, and CI runs tools from there. npm keeps each bin's target inside its own package;
- `engines`: npm only warns when it does not match (`engine-strict` is off), and the check does not compare it with
  this repository's Node;
- `deprecated` text: npm 10 prints it with an `npm warn deprecated` prefix on every line and escapes control
  characters other than colour codes, so it cannot start a workflow command in the CI log;
- the user and global npmrc and the `npm_config_*` variables of the machine that runs `npm ci` (the CI workflow sets
  none): the check assumes npm's defaults there, `legacy-peer-deps` off in particular. With `legacy-peer-deps` on, npm
  builds no peer dependencies and may write a peer as optional, which the check then reports;
- models, fonts and other files that are not npm packages (below).

Models and fonts are not npm packages:
- models: [engines/models.md](engines/models.md);
- fonts: `assets/fonts/licenses/`.

## System tools

FFmpeg and Blender are not npm packages either, and the gate above does not see them. FAE never bundles them and
never links them: each one runs as a separate executable, in its own process.

**FFmpeg (ffmpeg and ffprobe).**
- Build: the Ubuntu 24.04 package, `ffmpeg version 6.1.1-3ubuntu5` here. `scripts/setup.sh` installs it with apt when
  no `ffmpeg` is found, and refuses a build that lacks the filters `subtitles`, `flite`, `rubberband`, `xfade`,
  `ebur128`, `blackdetect`, `signalstats`, `atempo` or the encoder `libx264`. CI installs the same package on
  `ubuntu-24.04`.
- Licence: the build is configured with `--enable-gpl` (it contains libx264 and libx265), so the binary is
  GPL-2.0-or-later; registry entry `ffmpeg-metrics` in [RESOURCE_REGISTRY.md](resources/RESOURCE_REGISTRY.md). It is
  the only software H.264 encoder in this build (libopenh264 is absent).
- Invocation: every call starts `FAE_FFMPEG` / `FAE_FFPROBE` (read on every call), else `ffmpeg` / `ffprobe` on PATH
  (`ffmpegBin()` / `ffprobeBin()` in `src/lib/media/ffmpeg.ts`), so one variable switches every use.
- Pin: the minor version `6.1` (`FFMPEG_PIN` in `src/pipeline/preflight.ts`). Preflight `tools.ffmpeg` is an error when
  ffmpeg or ffprobe cannot be started and a warning for another version (outputs may differ). `tools.ffmpeg.caps` is an
  error when the build lacks an encoder, filter or muxer the run needs (`ffmpegNeeds`: `prores_ks` and `mov` only for
  the ProRes master, `libx265` only for the HEVC output).
- Record: `encoderInfo()` reads `ffmpeg -version` and `ffmpeg -buildconf`; each film's encoding record keeps the
  version line, a hash of the build configuration, the licence that configuration gives the binary (GPL, LGPL or
  nonfree) and the executable, for the film and for each distinct encoder of its shot intermediates
  (`encodingRecord` in `src/lib/media/encoding.ts`).

**Blender.**
- Versions: pinned by role in [config/blender.json](../config/blender.json) (`production` and `generation`: 5.0.1;
  4.5.17 stays installable for comparison). `scripts/setup-blender.sh` downloads only from `download.blender.org`,
  checks the pinned SHA-256 and installs under `/opt`. `FAE_BLENDER` (or `cycles.blender` in `config/render.json`)
  overrides every role for one session. Details: [BLENDER_ENVIRONMENT.md](BLENDER_ENVIRONMENT.md).
- Licence: GPL-3.0-or-later (registry entry `blender-cycles`).
- Invocation: headless (`-b --factory-startup`) in its own process, through `runBlender` in
  `src/engines/cycles/blender.ts`, the one source file that starts Blender for work (`tests/cycles-abort.test.ts`). On
  Linux `runBlender` starts it through `setpriv --pdeathsig KILL` (util-linux, part of the base system) and a shell line
  that ends when the starting process is already gone, so Blender ends with the process that started it, whenever that
  is killed; without `setpriv` it starts Blender directly.
- CI has no Blender: the Blender-gated tests skip there ([TESTING.md](TESTING.md)).

**Policy: open owner decision P6-O1.** Using GPL tools only as separate executables, as above, is the policy the
plan proposes. It is not confirmed: P6-O1 is open (owner). The plan's recommendation: "Confirm. Keep HEVC opt-in after
confirmation." Until it is decided, H.264 stays libx264 in a separate ffmpeg process, and the `hevc@1.0.0` output is
refused by the encoder and by the spec validator
([PART6_DECISIONS.md](engine-evaluation/PART6_DECISIONS.md#p6-o1-gpl-tools-as-separate-executables-and-hevc)).


<!-- generated by scripts/deps-report.mjs — do not edit by hand; run: npm run deps:report -- --write -->

### Direct dependencies

| Package | Range | Locked | Kind | Licence | Purpose |
|---|---|---|---|---|---|
| `@dimforge/rapier3d-deterministic-compat` | 0.21.0 | 0.21.0 | runtime | Apache-2.0 | physics engine solver (rigid, articulated, cloth, FEM; cross-platform deterministic build) — docs/physics/adr/ADR-002-rigid-technology.md |
| `kokoro-js` | ^1.2.1 | 1.2.1 | runtime | Apache-2.0 | local neural TTS (Kokoro-82M) via @huggingface/transformers / ONNX Runtime |
| `opentype.js` | ^1.3.4 | 1.3.4 | runtime | MIT | font metrics for caption layout |
| `three` | ^0.187.0 | 0.187.0 | runtime | MIT | 3D runtime (bundled into dist/runtime) |
| `zod` | ^4.6.7 | 4.6.7 | runtime | MIT | spec and config validation |
| `jolt-physics` | 1.1.2 | 1.1.2 | optional | MIT | optional second rigid-body solver of the physics engine (opt-in, never the default; loaded only when a caller selects it) — docs/physics/JOLT_ADAPTER.md, docs/physics/adr/ADR-034-jolt-adoption.md |
| `@types/node` | ^22.20.7 | 22.20.7 | dev | MIT | types |
| `@types/opentype.js` | ^1.3.10 | 1.3.10 | dev | MIT | types |
| `@types/three` | ^0.187.0 | 0.187.0 | dev | MIT | types |
| `playwright` | 1.63.0 | 1.63.0 | dev | Apache-2.0 | headless Chromium driver (pinned to the pre-installed browser) |
| `prettier` | 3.10.3 | 3.10.3 | dev | MIT | formatting |
| `tsx` | ^4.23.16 | 4.23.16 | dev | MIT | run TypeScript |
| `typescript` | ^5.9.3 | 5.9.3 | dev | Apache-2.0 | typecheck |
| `vite` | ^8.4.4 | 8.4.4 | dev | MIT | runtime bundle |
| `vitest` | ^5.1.2 | 5.1.2 | dev | MIT | tests |

### All installed packages (185, from package-lock.json)

| Licence | Packages | Note |
|---|---|---|
| MIT | 113 |  |
| Apache-2.0 | 25 |  |
| BSD-3-Clause | 14 |  |
| MPL-2.0 | 12 | `lightningcss` (dev only, CSS step of Vite); file-level copyleft applies only if its files are modified. |
| LGPL-3.0-or-later | 10 | libvips binaries of `sharp` (optional, pulled by @huggingface/transformers); dynamically linked, unmodified — LGPL obligations are met by not modifying/statically linking them. |
| ISC | 4 |  |
| Apache-2.0 AND LGPL-3.0-or-later | 3 | libvips binaries of `sharp` (optional, pulled by @huggingface/transformers); dynamically linked, unmodified — LGPL obligations are met by not modifying/statically linking them. |
| Apache-2.0 AND LGPL-3.0-or-later AND MIT | 1 | libvips binaries of `sharp` (optional, pulled by @huggingface/transformers); dynamically linked, unmodified — LGPL obligations are met by not modifying/statically linking them. |
| BlueOak-1.0.0 | 1 | permissive (tar/minipass family, used by the model downloader). |
| 0BSD | 1 |  |
| (MIT OR CC0-1.0) | 1 |  |

### Packages with an install script (4, from package-lock.json)

| Package | Locked | On the install-script allow-list |
|---|---|---|
| `esbuild` | 0.28.2 | yes |
| `fsevents` | 2.3.3 | yes |
| `onnxruntime-node` | 1.21.0 | yes |
| `protobufjs` | 7.6.6 | yes |

<!-- end generated -->
