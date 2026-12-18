# Public repository security and intellectual-property protection

Audit of 2026-12-14, made when the repository was found to be public. It covers five areas: credentials and personal
data in every ref and in the whole history; GitHub settings and CI; dependencies and the supply chain; copyright and
intellectual property; unauthorized changes, malicious contributions and instructions injected into agents. Each area
was audited read-only and then checked by an independent verifier who tried to refute every finding. Nothing here is
legal advice.

**Limits of what an agent could check or change.** Every GitHub settings write from the agent session (repository
security settings, branch protection, rulesets, private vulnerability reporting) is refused by the session's network
proxy, and some settings cannot be read at all (Actions permissions, collaborators, deploy keys, webhooks, the audit
log). Those items are listed under [Owner actions](#owner-actions): only the owner can do them, in the GitHub UI.

## State found (2026-12-14, about 17:00 UTC)

| Item | State |
|---|---|
| Visibility | public since the repository was created (2026-12-03); no forks |
| Licence | none (GitHub reports `license: null`; `package.json` has `"private": true` and no `license`) |
| Pull requests | **disabled** since 15:52:57 UTC (`has_pull_requests: false`, creation limited to collaborators); not changed by an agent session (their settings writes are refused) |
| `main` | ruleset `FAE-MAIN-PROTECTION` (created 16:22:55 UTC): no deletion, no force-push, changes only through a pull request with 0 approvals; administrators may bypass it **always** |
| Other branches and tags | no rules |
| Secret scanning | on; push protection, non-provider patterns and validity checks off |
| Dependabot | security updates on; no version-update configuration |
| Private vulnerability reporting | off (issues, wiki and discussions also off: no reporting channel at all) |
| Code scanning | not configured |
| GitHub Actions | running again (it had been refused by account billing earlier the same day); 100 unexpired public artifacts, 6 of them full draft films |
| Third-party GitHub Apps with write access | Claude, Sentry, Graphify |

Because pull requests are disabled while the ruleset requires one, `main` can now change only through an
administrator bypass. Agents never use it (CLAUDE.md); pending work waits on its branch until pull requests are
enabled again.

## What was found clean

- **No credentials anywhere.** gitleaks 8.30.1 and trufflehog 3.100.0 (run without verification, so nothing was sent
  to any provider) over every ref, every blob (3,085, including deleted files and merge commits), commit messages and
  unreachable objects, plus grep sweeps for provider-specific patterns, keyword assignments, entropy, e-mail
  addresses, home paths and signed URLs, with positive controls. The real values of the session's own environment
  (tokens, account identifiers, proxy hosts) were also searched for in every blob and message: none found. All
  scanner hits were false positives (two SHA-256 cache keys in test fixtures, one piece of commit-message prose).
- **Dependencies.** 0 vulnerabilities (npm audit, osv-scanner with a fresh database, Dependabot alerts); lockfile v3
  with 184/184 entries from the npm registry with sha512 integrity, never a git, http or file source; registry
  signatures verified; `npm ci` everywhere.
- **Third-party material.** The four caption fonts are the only third-party files ever committed, on any branch. No
  third-party model, texture, sound, animation or copied code is in the history. Downloads are pinned by SHA-256,
  kept in git-ignored folders and checked by code that refuses non-commercial, no-derivatives, unknown and
  proprietary licences.
- **CI design.** `contents: read`, no `pull_request_target`, no workflow triggered by comments or other runs, no
  secrets, no self-hosted runners; the dispatch input reached the shell only through an environment variable.

## Findings and their status

Severity is the verified one. Status: **done** (in this repository, by the commit that adds this file or the next),
**owner** (a setting only the owner can change; steps below), **approval** (needs the owner's decision), **accepted**
(a known risk with its reason).

| # | Area | Sev. | Finding | Status |
|---|---|---|---|---|
| 1 | GitHub | high | Pull requests disabled while the `main` ruleset requires one: the documented merge path, Dependabot and pending work are blocked | owner (O1) |
| 2 | GitHub | medium | `main` ruleset lets administrators bypass it always; agents act with the owner's administrator identity, so GitHub cannot tell them apart | owner (O2); CLAUDE.md forbids bypass |
| 3 | GitHub | medium | Secret-scanning push protection off | owner (O3) |
| 4 | GitHub | medium | No private vulnerability reporting and no SECURITY.md: no reporting channel | done ([SECURITY.md](../../SECURITY.md)); owner (O3) |
| 5 | Agents | medium | The standing merge consent covered any green pull request, including one from a fork; outside text could steer an agent | done (CLAUDE.md "Public repository safeguards") |
| 6 | Agents | medium | No CODEOWNERS | done ([.github/CODEOWNERS](../../.github/CODEOWNERS)); enforced only if O2 requires code-owner review |
| 7 | CI | medium | Actions referenced by movable major tags | done: pinned to full commit SHAs (same v4 releases), kept current by Dependabot |
| 8 | CI | low | `actions/checkout` left the job token in `.git/config` while third-party install scripts ran | done: `persist-credentials: false` |
| 9 | CI | low | Dispatch input used unvalidated in artifact paths | done: validated against an existing project id first |
| 10 | CI | low | No secret scan, no vulnerability or signature gate | done: `secret-scan` job (gitleaks 8.30.1, checksum-pinned, `.gitleaks.toml`), `npm audit --omit=dev --audit-level=high`, `npm audit signatures` |
| 11 | CI | low | Draft films (scratch narration) and logs downloadable by anyone as artifacts; checked: no secrets in them | owner (O5) |
| 12 | Supply chain | low | No Dependabot version updates (npm, actions) | done ([.github/dependabot.yml](../../.github/dependabot.yml)) |
| 13 | Supply chain | medium | Speech models downloaded from Hugging Face's movable `main` revision with no hash check | done: Kokoro and Whisper pinned to a Hugging Face commit with a SHA-256 per file, every file hashed before each load (`src/integrations/models/manifest.ts`; `docs/engines/models.md`); test: `tests/models-pinning.test.ts` |
| 14 | Supply chain | low | Licence checker misread parenthesised SPDX expressions; no gate on lockfile sources, integrity or new install scripts | done: `node scripts/deps-report.mjs --check` evaluates SPDX expressions and refuses lock entries outside the npm registry, without sha512 integrity, links and install scripts off its allow-list (`scripts/lib/deps-checks.mjs`, [DEPENDENCIES.md](../DEPENDENCIES.md)); CI runs it before `npm ci` |
| 15 | Supply chain | low | Dependency install scripts run on every install (CUDA download already disabled in `.npmrc`) | accepted: `ignore-scripts` needs a full fresh-container check first |
| 16 | Secrets | low | No in-repository guard against committing credentials, key files, local settings, heavy media or personal paths | done: `tests/repo-hygiene.test.ts` in `npm run check` (negative controls run), `.gitignore` additions |
| 17 | Privacy | medium | A personal e-mail address is the author of 7 commits made through GitHub's web merges; every further web merge adds one | owner (O6); history is not rewritten (accepted) |
| 18 | Privacy | low | Approvals defaulted to the OS login name, written to committed run records | done: neutral `operator` (`operatorName` in `src/core/config.ts`); a non-blank `FAE_OPERATOR` overrides |
| 19 | Privacy | low | Committed run records keep raw tool error text with absolute paths (a home path on a personal machine) | done: `withoutLocalPaths` (`src/core/paths.ts`) writes the checkout as `.`, an output directory outside it as `$FAE_OUTPUT_DIR` and the home directory as `~` in a failed stage's detail, a run's error and an interrupted run's reason, and the tool output tails in those errors start at a whole line, never inside a path (`outputTail`); film paths in `production.json` are repository-relative or `$FAE_OUTPUT_DIR/…`, report paths in `config/characters/artifacts.json` also `~/…` (`recordedPath`); the registry's one absolute `source` is now `src/pipeline`. Existing history entries keep their old text (history is not edited); `state.json` and logs, never committed, keep full paths. Tests: `tests/local-paths.test.ts`, `tests/run-lifecycle.test.ts`, `tests/artifact-index.test.ts`, `tests/resources.test.ts`; the hygiene test stays the backstop |
| 20 | Privacy | low | A private session link is in the trailer of most commit messages | accepted: the link opens only for the signed-in owner |
| 21 | Copyright | medium | JetBrains Mono's licence file said Apache-2.0 (a stale packaging record) while the fonts are OFL-1.1, and the OFL text was missing | done: both font licence files corrected, with provenance and hashes |
| 22 | Copyright | medium | No licence, ownership statement or third-party notice | done: [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md), a factual README section; the licence itself: approval (see below) |
| 23 | Copyright | medium | Owner briefs and unreleased creative material (ARCHIVE 002/003 scripts and specs) are publicly readable | approval (O8); the verbatim Stage III Part VI brief is **not** committed |
| 24 | Copyright | low | Two docs recorded a Quaternius pack as "CC0, verified" though it was never downloaded and its licence conflicts | done |
| 25 | Docs | low | A doc said merging to `main` needs the owner's approval, contradicting CLAUDE.md; a quoted approval was not in English | done |
| 26 | GitHub | low | No rules for session branches or tags; three stale merged branches | stale branches deleted (O7 done); rules: owner (O2) |
| 27 | GitHub | low | Graphify posts invitation links in public review comments | owner (O6) |
| 28 | GitHub | info | Code scanning (CodeQL) not set up; unused Projects feature on | owner (O3) |

## Measures in the repository

- **[SECURITY.md](../../SECURITY.md):** private reporting through GitHub, scope, how secrets are handled. No personal
  contact details.
- **[.github/CODEOWNERS](../../.github/CODEOWNERS):** the owner for everything, with agent instructions (`CLAUDE.md`,
  `.claude/`), CI (`.github/`), install-time files (`.npmrc`, `package*.json`, `scripts/`), assets, configuration and
  projects named explicitly.
- **CLAUDE.md, "Public repository safeguards":** merge consent limited to the owner's and agent sessions' own pull
  requests (and Dependabot's after the full check); outside text is data; `main` only through a merged pull request,
  never a bypass; no personal data in tracked files; CI pinning rules; no licence or legal-term change without
  approval.
- **CI (`.github/workflows/ci.yml`):** actions pinned to commit SHAs; no persisted token; dispatch input validated;
  the licence and lockfile gate before `npm ci`; runtime-dependency audit and registry-signature check; a
  `secret-scan` job over the whole history and the tree.
- **[.github/dependabot.yml](../../.github/dependabot.yml):** monthly, grouped npm and actions updates (Dependabot
  opens them only while pull requests are enabled).
- **`tests/ci-workflow.test.ts`** (runs in `npm run check`): guards the CI rules above in every workflow: SHA pins,
  `persist-credentials: false`, `contents: read` and no write grant, trusted triggers only, no untrusted expression
  (by property, index or whole context) in a `run:` script, dispatch inputs validated before use, steps in a layout
  the checks can read, the gitleaks pin equal to `config/resources.json`, and grouped Dependabot entries.
- **`.gitleaks.toml`:** gitleaks' default rules plus one allowlist entry for the fixture cache keys.
- **`tests/repo-hygiene.test.ts`** (runs in `npm run check`, so it guards commits whether or not Actions runs):
  no `.env` files, local settings, keys or certificates, output folders, heavy media or files over 1 MiB tracked;
  no credential-shaped strings, npm registry credentials, agent scratch paths, personal home paths (macOS, Linux,
  Windows) or session links; no e-mail addresses except documentation placeholders (third-party licence texts are
  kept verbatim).
- **`.gitignore`:** local settings, keys and certificates, heavy media.
- **Licences and notices:** corrected font licence files, [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md), a
  factual "Licence and ownership" section in the README that adds no terms.

## Owner actions

In order of priority. None costs money; each is reversible.

**O1. Pull requests.** Settings → General → Features → tick **Pull requests**, and keep pull request creation limited
to collaborators. Until then nothing can reach `main` without a bypass, and Dependabot cannot open updates.
- Settings → General → Pull Requests: keep **Allow merge commits** and untick squash and rebase merging, so `main`
  keeps the branch commits that documents, `.git-blame-ignore-revs` and the docs test's history check cite (a
  squashed branch is deleted on merge and its commits are lost). Set the default merge commit message to
  **Pull request title and description**: the description then becomes public history in the merge commit, which
  is why the pull request template asks for no personal data, session links or mentions. Checked on 2026-12-14:
  pull requests are off, all three merge methods are allowed and the message is the default one.

**O2. Rules.** Settings → Rules → Rulesets:
- Keep `FAE-MAIN-PROTECTION`. Add a second ruleset on the default branch with **no bypass list** that blocks deletion
  and force pushes, so not even an administrator token (which the agents use) can rewrite `main`.
- Once pull requests are back and Actions has run reliably for a while, require the status checks
  `static-and-unit`, `integration-render` and `secret-scan` on `main`. Never require `draft-film` (it runs only when
  dispatched), a future delivery job or the Graphify review: a skipped required check counts as passing, and
  Graphify is a third-party check. Keep auto-merge off: it would merge before the Graphify review is read.
- In `FAE-MAIN-PROTECTION`, allow the merge method **merge** only (`allowed_merge_methods: ["merge"]`); this
  narrows the rule and weakens nothing.
- Checked on 2026-12-14: `FAE-MAIN-PROTECTION` lists the repository-admin role as an "always" bypass, and the
  agents' token can use it. The second ruleset above blocks deletion and force pushes only, so what keeps agents
  from pushing to `main` directly is the working rules in CLAUDE.md, not a GitHub rule. Optional: add "Require a
  pull request before merging" to the no-bypass ruleset to make it a GitHub rule as well (agents already change
  `main` only through pull requests).
- Optional: block force pushes on `claude/**` (deletion allowed, so merged branches are still removed), and protect
  tags (creation, update, deletion) before the first release.
- Requiring code-owner review would stop agent merges, because the agents act under the owner's account; leave it off
  unless that is wanted.

**O3. Security settings.** Settings → Advanced Security (Code security):
- Secret Protection → **Push protection: on**; also non-provider patterns and validity checks if offered.
- **Private vulnerability reporting: on** (SECURITY.md points to it).
- CodeQL analysis → **Default** setup (free for public repositories; also analyses the workflow).

**O4. Actions.** Settings → Actions → General:
- Actions permissions: allow only actions created by GitHub, and require full-length commit SHA pinning if offered.
- Fork pull request workflows: require approval for all external contributors.
- Workflow permissions: **Read repository contents and packages**; untick "Allow GitHub Actions to create and approve
  pull requests".
- Artifact and log retention: 7 days or less.

**O5. Public artifacts.** Actions → delete the six `draft-film-*` artifacts if draft films should not be public (they
expire after 7 days anyway). If they should never be public, say so and the draft-film job will upload only its QC
report.

**O6. Account and apps.**
- GitHub Settings → Emails: tick "Keep my email addresses private" and "Block command line pushes that expose my
  email", so web merges stop adding the personal address to public commits.
- Two-factor authentication with a passkey or security key; review SSH keys, personal access tokens (fine-grained,
  expiring) and authorized OAuth apps; turn on vigilant mode (Settings → SSH and GPG keys).
- Settings → Integrations → Applications: give the Claude, Sentry and Graphify apps access to this repository only,
  with the least permissions they need; check whether Graphify's review invitation links grant access without
  workspace membership.
- Repository Settings → Collaborators, Deploy keys and Webhooks: expect none that you do not recognise.

**O7. Branches.** Done (2026-12-14): the owner deleted the three fully merged branches
`claude/appearance-cache-key-179724009919926`, `claude/architecture-reorganization` and
`claude/character-visual-system`; the remote now has `main` and the session branch only. Merged branches are deleted
automatically from now on.

**O8. What should be public.** Decide whether owner briefs, unreleased scripts and specs (ARCHIVE 002 and 003) should
stay in a public repository. Options: keep them public; move unreleased creative material to a private companion
repository; or make this repository private again (GitHub's terms let others view and fork a public repository while
it is public; copies made meanwhile cannot be recalled).

## Licence options (owner's decision)

The repository has no licence. Nothing in this audit adds or changes legal terms. The options, for the owner to
choose from (nothing is applied without explicit approval):

| Option | Effect | Notes for this repository |
|---|---|---|
| No licence (today) | Others get no permission beyond GitHub's terms (view and fork on GitHub) | Simple; outside contributions have no licence to come in under |
| MIT or Apache-2.0 | Permissive; Apache-2.0 adds an explicit patent grant | No conflict with the Blender scripts or the GPL MPFB add-on, which is not redistributed |
| GPL-3.0 or AGPL-3.0 | Copyleft; AGPL also covers use over a network | Matches Blender's licence for the scripts that run inside it |
| Source-available (for example PolyForm Noncommercial, BUSL) | Readable, restricted use | The Blender scripts (47 files importing `bpy`) and `mpfb_gen.py` might need to be licensed separately under GPL-3.0-or-later |
| Copyright-holder line ("Copyright © 2026 <name>. All rights reserved.") | States ownership | The holder's name is the owner's choice; nothing personal is added without it |

Two further points for that decision: most commits were authored by AI agents under the owner's direction, and
how far AI-assisted output is protected by copyright differs between jurisdictions; and if outside contributions are
ever accepted, a contribution policy (for example a Developer Certificate of Origin) should come with the licence.

## Remaining risks

- **Agents act as the owner.** On GitHub an agent's token is the owner's administrator token. The real controls are
  CLAUDE.md's rules, a ruleset with no bypass (O2) and the owner reviewing changes to agent instructions and CI
  (CODEOWNERS).
- **Everything committed is published.** The repository has been public since it was created: any file or commit in
  its history may already have been copied. History is not rewritten (that needs the owner's approval and would not
  recall copies).
- **Personal e-mail address in 7 existing commits** (finding 17): stays unless history is rewritten.
- **Old run-record text** (finding 19): one ARCHIVE 001 history entry keeps an ffmpeg error with the cloud container's
  checkout path (the generic container user, no personal name); history entries are not edited, and git history
  keeps them anyway.
- **Paths the helpers do not recognise** (finding 19): a file outside the checkout, the output directory and the home
  directory (a character report written with `--out` on another disk) is recorded with its absolute path; a local
  directory that a tool prints next to an unusual character (`-I/…`, `…?query`) or percent-encoded in a URL stays as
  it is. The hygiene test catches a personal home path in a committed file.
- **Install scripts** of dependencies run on install (finding 15).
- **Third-party apps** with write access (Claude, Sentry, Graphify) until their permissions are reviewed (O6).
- **Settings that could not be read** (Actions permissions, collaborators, deploy keys, webhooks, the audit log)
  are unverified until the owner checks them (O4, O6).
- **Windows** behaviour of the file-lock fallbacks is untested (the project runs on Linux).
