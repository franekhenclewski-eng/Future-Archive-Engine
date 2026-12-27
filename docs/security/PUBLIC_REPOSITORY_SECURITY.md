# Public repository security and intellectual-property protection

Audit of 2026-12-14, made when the repository was found to be public. It covers five areas: credentials and personal
data in every ref and in the whole history; GitHub settings and CI; dependencies and the supply chain; copyright and
intellectual property; unauthorized changes, malicious contributions and instructions injected into agents. Each area
was audited read-only and then checked by an independent verifier who tried to refute every finding; for the last
area that check was made on 2026-12-18
([findings C-01 to C-14](#contribution-controls-findings-c-01-to-c-14-verified-on-2026-12-18)). Nothing here is legal
advice.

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

## State re-read on 2026-12-18 (about 03:40 UTC)

Read again with `gh api` GET requests only; nothing was changed. Rows not listed are as in the table above.

| Item | State |
|---|---|
| Pull requests | **enabled again** (`has_pull_requests: true`, creation still limited to collaborators): pull request 6 was merged on 2026-12-14 at 18:20 UTC, 7 is open. Who enabled them is not visible through the API |
| Merge settings | merge commits, squash and rebase all allowed; default merge commit message; auto-merge off; head branches deleted on merge |
| `main` | unchanged: the one ruleset `FAE-MAIN-PROTECTION` (administrator bypass "always", no required status checks, no signature rule, three merge methods); no classic branch protection |
| Other branches and tags | still no rules; the remote has `main` and the session branch only; no tags, releases or forks |
| Secret scanning | on; push protection, non-provider patterns and validity checks still off |
| Dependabot | security updates on, 0 open alerts |
| Private vulnerability reporting | still off |
| Code scanning | CodeQL default setup still not configured. GitHub lists two workflows of its own as active since 2026-12-15, "AI security scan" and "GitHub Agentic Autofix"; the second opened pull requests 8 and 9 (see finding 28) |
| GitHub Actions | CI passed on every head of pull request 7 it finished on (five since 2026-12-15); 109 unexpired public artifacts, 4 of them full draft films |
| Settings an agent session cannot read | unchanged: Actions permissions, collaborators, deploy keys, webhooks, environments, secret-scanning and code-scanning alerts |
| Where the measures below are | on the branch of pull request 7 only. `main` still has the workflow with `@v4` tags, no `secret-scan` job, and no `SECURITY.md`, CODEOWNERS, Dependabot configuration or pull request template (GitHub's community profile for `main`: 14 %) |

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
| 1 | GitHub | high | Pull requests disabled while the `main` ruleset requires one: the documented merge path, Dependabot and pending work are blocked | enabled again by 2026-12-14 18:20 UTC (O1, first step); the merge-method step of O1 is open |
| 2 | GitHub | medium | `main` ruleset lets administrators bypass it always; agents act with the owner's administrator identity, so GitHub cannot tell them apart | owner (O2); CLAUDE.md forbids bypass |
| 3 | GitHub | medium | Secret-scanning push protection off | owner (O3) |
| 4 | GitHub | medium | No private vulnerability reporting and no SECURITY.md: no reporting channel | done ([SECURITY.md](../../SECURITY.md)); owner (O3) |
| 5 | Agents | medium | The standing merge consent covered any green pull request, including one from a fork; outside text could steer an agent | done (CLAUDE.md "Public repository safeguards") |
| 6 | Agents | medium | No CODEOWNERS | done ([.github/CODEOWNERS](../../.github/CODEOWNERS)); enforced only if O2 requires code-owner review |
| 7 | CI | medium | Actions referenced by movable major tags | done: pinned to full commit SHAs, kept current by Dependabot (checkout v7.0.1, setup-node v7.2.0 and upload-artifact v7.0.2 now; v4 releases before). Each pin's comment is its exact release (`# v7.0.1`, each checked against its tag with `git ls-remote`), a form Dependabot rewrites with the pin (it left `# v4 (v4.4.0)` unchanged); `tests/ci-workflow.test.ts` requires that form |
| 8 | CI | low | `actions/checkout` left the job token in `.git/config` while third-party install scripts ran | done: `persist-credentials: false` |
| 9 | CI | low | Dispatch input used unvalidated in artifact paths | done: validated against an existing project id first |
| 10 | CI | low | No secret scan, no vulnerability or signature gate | done: `secret-scan` job (gitleaks 8.30.1, checksum-pinned, `.gitleaks.toml`), `npm audit --omit=dev --audit-level=high`, `node scripts/audit-signatures.mjs` (`npm audit signatures`; a checksum-pinned npm 11.21.3 audits every package again only when npm 10 fails on the stale attestation response of npm/cli#10300: see the note below the table) |
| 11 | CI | low | Draft films (scratch narration) and logs downloadable by anyone as artifacts; checked: no secrets in them | done: the `draft-film` job uploads its QC report only since 2026-12-22, and a workflow rule refuses an upload of anything but reports, logs and stills named as files outside a private repository (`publicUploads` in `tests/ci-workflow.test.ts`); the earlier draft films have expired |
| 12 | Supply chain | low | No Dependabot version updates (npm, actions) | done ([.github/dependabot.yml](../../.github/dependabot.yml)) |
| 13 | Supply chain | medium | Speech models downloaded from Hugging Face's movable `main` revision with no hash check | done: Kokoro and Whisper pinned to a Hugging Face commit with a SHA-256 per file, every file hashed before each load (`src/integrations/models/manifest.ts`; `docs/engines/models.md`); test: `tests/models-pinning.test.ts` |
| 14 | Supply chain | low | Licence checker misread parenthesised SPDX expressions; no gate on lockfile sources, integrity or new install scripts | done: `node scripts/deps-report.mjs --check` evaluates SPDX expressions and refuses lock entries outside the npm registry, without sha512 integrity, links and install scripts off its allow-list (`scripts/lib/deps-checks.mjs`, [DEPENDENCIES.md](../DEPENDENCIES.md)); CI runs it before `npm ci` |
| 15 | Supply chain | low | Dependency install scripts run on every install (CUDA download already disabled in `.npmrc`) | accepted: `ignore-scripts` needs a full fresh-container check first |
| 16 | Secrets | low | No in-repository guard against committing credentials, key files, local settings, heavy media or personal paths | done: `tests/repo-hygiene.test.ts` in `npm run check` (negative controls run), `.gitignore` additions |
| 17 | Privacy | medium | A personal e-mail address is the author of 7 commits made through GitHub's web merges; every further web merge adds one (9 on `main` by 2026-12-18) | owner (O6); history is not rewritten (accepted) |
| 18 | Privacy | low | Approvals defaulted to the OS login name, written to committed run records | done: neutral `operator` (`operatorName` in `src/core/config.ts`); a non-blank `FAE_OPERATOR` overrides |
| 19 | Privacy | low | Committed run records keep raw tool error text with absolute paths (a home path on a personal machine) | done: `withoutLocalPaths` (`src/core/paths.ts`) writes the checkout as `.`, an output directory outside it as `$FAE_OUTPUT_DIR` and the home directory as `~` (as HOME and as the user database name it, so also when HOME is empty or `/`) in a failed stage's detail, a run's error and an interrupted run's reason, and the tool output tails in those errors start at a whole line, never inside a path (`outputTail`); film paths in `production.json` are repository-relative or `$FAE_OUTPUT_DIR/…`, report paths in `config/characters/artifacts.json` also `~/…` (`recordedPath`); the registry's one absolute `source` is now `src/pipeline`. Existing history entries keep their old text (history is not edited); `state.json` and logs, never committed, keep full paths. Tests: `tests/local-paths.test.ts`, `tests/run-lifecycle.test.ts`, `tests/artifact-index.test.ts`, `tests/resources.test.ts`; the hygiene test stays the backstop |
| 20 | Privacy | low | A private session link is in the trailer of most commit messages | accepted: the link opens only for the signed-in owner |
| 21 | Copyright | medium | JetBrains Mono's licence file said Apache-2.0 (a stale packaging record) while the fonts are OFL-1.1, and the OFL text was missing | done: both font licence files corrected, with provenance and hashes |
| 22 | Copyright | medium | No licence, ownership statement or third-party notice | done: [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md), a factual README section; the licence itself: approval (see below) |
| 23 | Copyright | medium | Owner briefs and unreleased creative material (ARCHIVE 002/003 scripts and specs) are publicly readable | approval (O8); the verbatim Stage III Part VI (global stage 4) brief is **not** committed |
| 24 | Copyright | low | Two docs recorded a Quaternius pack as "CC0, verified" though it was never downloaded and its licence conflicts | done |
| 25 | Docs | low | A doc said merging to `main` needs the owner's approval, contradicting CLAUDE.md; a quoted approval was not in English | done |
| 26 | GitHub | low | No rules for session branches or tags; three stale merged branches | stale branches deleted (O7 done); rules: owner (O2) |
| 27 | GitHub | low | Graphify posts invitation links in public review comments | owner (O6) |
| 28 | GitHub | info | Code scanning (CodeQL) not set up; unused Projects feature on | owner (O3). Since 2026-12-15 GitHub's own "AI security scan" and "GitHub Agentic Autofix" workflows run instead; their alerts cannot be read from an agent session, and the last scan of `main` (2026-12-15 20:15 UTC) failed |

**Row 10, the signature gate's fallback (since 2026-12-20).** `npm audit signatures` stays the gate. A second pass
runs only when it fails with `EMISSINGSIGNATUREKEY` and pacote's message "has attestations but no corresponding public
key(s) can be found", and with no other error: the symptom of npm/cli#10300, a cached attestation response that holds
only the keyless provenance. That pass is npm 11.21.3, downloaded as its registry tarball and checked against the
sha512 value committed in `scripts/lib/audit-signatures.mjs` before it is unpacked or run; its result replaces the
first pass's, and it still requires a valid registry signature for every package. An invalid or missing signature, an
invalid attestation and any other error are never retried. A download, checksum or unpack failure fails the step.
The one relaxation, in that pass and for every package in it: an attestation response with only keyless provenance is
accepted after Sigstore verifies it, so a missing keyed publish attestation is no longer required (a keyed attestation
that is present must still match a registry key). Nothing else changes: the same packages, registry and configuration, the same read-only job token, no new action.
Details and when to remove it: [DEPENDENCIES.md](../DEPENDENCIES.md), "Registry signature gate".

### Contribution controls: findings C-01 to C-14, verified on 2026-12-18

The audit's verifier for the area "unauthorized changes, malicious contributions and injected instructions" did not
run on 2026-12-14, so its fourteen findings went into the table above (findings 1, 2, 4 to 9, 26 and 28) and into
the owner actions without the independent check the other areas had. Each was checked on 2026-12-18 against the code
on the branch of pull request 7 (at commit `04e112c`) and the GitHub settings an agent session can read. **Refuted**
means it is no longer true; **handled** names the file or commit that deals with it; **confirmed** means it is still
true and says who can change it.

| Id | Finding of 2026-12-14 | Verdict | Evidence, and where it is handled |
|---|---|---|---|
| C-01 | Pull requests disabled, so the pull request rule on `main` had no effect | refuted today (true then; the owner enabled them) | `has_pull_requests: true`; pull request 6 merged on 2026-12-14 at 18:20 UTC. O1, first step |
| C-02 | `main` ruleset: administrator bypass "always", no required status checks, no signature rule | confirmed; owner | Ruleset `FAE-MAIN-PROTECTION` is unchanged since it was created: one bypass actor (the repository-admin role, mode `always`), the rules deletion, non-fast-forward and pull request (0 approvals) only; the agents' token reports `current_user_can_bypass: always`. O2, including the bypass-mode and signature steps added on 2026-12-18 |
| C-03 | The standing merge consent covered any green pull request, and agents act with the owner's identity | handled as far as a file can; the identity part is confirmed | CLAUDE.md "Public repository safeguards" (commit `f7fe2c4`) limits the consent to the owner's, agent sessions' and checked Dependabot pull requests and treats outside text as data. GitHub still cannot tell an agent from the owner: see [Remaining risks](#remaining-risks). Pull requests 8 and 9 were opened by GitHub's autofix app from branches of this repository and merged under the owner's account; the API does not show whether a person or a session merged them. They are not the owner's, a session's or Dependabot's, so a session merges such a pull request only with the owner's approval in the conversation |
| C-04 | No CODEOWNERS, SECURITY.md, CONTRIBUTING.md or pull request template | handled | [.github/CODEOWNERS](../../.github/CODEOWNERS) and [SECURITY.md](../../SECURITY.md) (commit `f7fe2c4`), [.github/pull_request_template.md](../../.github/pull_request_template.md) (commit `4c271d1`); GitHub reports no CODEOWNERS errors on the branch. [CONTRIBUTING.md](../../CONTRIBUTING.md) was added on 2026-12-18: it states the current settings and adds no terms. GitHub's community profile reads `main`, so it stays at 14 % until pull request 7 is merged. A code of conduct and a licence were not added: the licence is the owner's decision (below) |
| C-05 | Private vulnerability reporting off while issues are off too | confirmed; owner | `private-vulnerability-reporting` returns `enabled: false`; `has_issues: false`. O3. SECURITY.md says what a reporter does while the button is missing |
| C-06 | CI actions not pinned to commit SHAs; checkout kept the job token on disk | handled on the branch of pull request 7 | Commit `f7fe2c4`: every `uses:` is a full commit SHA and all four checkouts set `persist-credentials: false`; `tests/ci-workflow.test.ts` guards both. `main` still has the old workflow (eight `@v4` references) until pull request 7 is merged |
| C-07 | No guard test for CI workflows, agent configuration or supply-chain files | confirmed in part; fixed on 2026-12-18 | Workflows were already guarded by `tests/ci-workflow.test.ts`, and lockfile sources, integrity and dependency install scripts by `node scripts/deps-report.mjs --check` (finding 14). Agent configuration, `.npmrc` and the root package's own install scripts were guarded only against local-only files (`.claude/settings.local.json`, `CLAUDE.local.md`) and an npm credential in `.npmrc`: `tests/repo-hygiene.test.ts` now guards each (see [Measures](#measures-in-the-repository)). Checked with npm 10.9.9 in a scratch package: `npm ci` runs the root `preinstall`, `install`, `postinstall`, `prepublish`, `preprepare`, `prepare` and `postprepare` scripts, and `predependencies`, `dependencies` and `postdependencies` when the install changes `node_modules`; with a `binding.gyp` in the root and no `install` or `preinstall` script it runs `node-gyp rebuild`, which runs commands named in that file |
| C-08 | Actions settings (fork pull request approval, default token, allowed actions) cannot be verified | confirmed (still unreadable); owner | Every `actions/permissions` path still returns 403 to an agent session. O4 |
| C-09 | Collaborators, deploy keys, webhooks, installed apps and the owner's two-factor setting cannot be verified | confirmed (still unreadable); owner | Collaborators, deploy keys, webhooks and environments still return 403; the user record returns no value for two-factor authentication. O6 |
| C-10 | Three stale, fully merged `claude/*` branches on the remote | handled by the owner | The remote has `main` and the session branch only. O7 |
| C-11 | No rules for session branches (`claude/**`) or tags | confirmed; owner (optional) | The rules that apply to the session branch are `[]`; there are no tags or releases. O2, optional step |
| C-12 | CodeQL code scanning not configured | confirmed; owner | `code-scanning/default-setup` returns `not-configured`. O3. GitHub's own "AI security scan" has run since 2026-12-15 (finding 28) |
| C-13 | One unsigned commit on `main`; signatures not enforced | confirmed; owner | 339 of the 340 commits on `main` have a verified signature; `a6f82aa` has none. All 97 commits of pull request 7 are verified. No rule requires signatures. O2, signature step |
| C-14 | The dispatch input reached artifact paths, and `projectDir` joined an unvalidated id | handled | The workflow's "Validate the project id" step (commit `f7fe2c4`) accepts only an existing project with a plain id; `projectDir` (`src/core/paths.ts`) rejects an id with any character other than letters, digits, `_` and `-` (commit `894a9b9`; test in `tests/pipeline.test.ts`) |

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
  the licence and lockfile gate before `npm ci`; runtime-dependency audit and registry-signature check (with the
  checksum-pinned npm 11 second pass of row 10's note); a `secret-scan` job over the whole history and the tree.
- **[.github/dependabot.yml](../../.github/dependabot.yml):** monthly, grouped npm and actions updates (Dependabot
  opens them only while pull requests are enabled).
- **`tests/ci-workflow.test.ts`** (runs in `npm run check`): guards the CI rules above in every workflow: SHA pins,
  each with a comment in the form of one exact release (`# vX.Y.Z`, which Dependabot keeps current),
  `persist-credentials: false`, `contents: read` and no write grant, trusted triggers only, no untrusted expression
  (by property, index or whole context) in a `run:` script, dispatch inputs validated before use, steps in a layout
  the checks can read, the gitleaks pin equal to `config/resources.json`, the signature gate run through
  `scripts/audit-signatures.mjs` after `npm ci` (no bare `npm audit signatures`, `npx --yes` or global install), and
  grouped Dependabot entries.
- **`.gitleaks.toml`:** gitleaks' default rules plus allowlist entries for known false positives, each with its
  reason: the fixture cache keys, and three exact matches of the `generic-api-key` rule, each bound to one file
  (Rapier state hashes in the Jolt benchmark record, generator-source cache keys in a test, a run-lock UUID in a
  test). Any other value in those files is still reported.
- **`tests/repo-hygiene.test.ts`** (runs in `npm run check`, so it guards commits whether or not Actions runs):
  no `.env` files, local settings, keys or certificates, output folders, heavy media or files over 1 MiB tracked;
  no credential-shaped strings, npm registry credentials, agent scratch paths, personal home paths (macOS, Linux,
  Windows) or session links; no e-mail addresses except documentation placeholders (third-party licence texts are
  kept verbatim). It also keeps what an agent session and `npm ci` obey to a reviewed set (finding C-07 above): no
  tracked agent configuration other than `CLAUDE.md` and one `SKILL.md` per skill in the root `.claude/skills` whose
  front matter has a name and a description only, written from column 0 (so no committed settings file, hook, MCP
  server list, sub-agent, command, nested or local instruction file, no `.claude` directory below the root, and no
  tool grant in a skill); no `.npmrc` setting off its list or with another value; `package.json` stays private with
  none of the ten scripts an install runs, and there is no root `binding.gyp`. Adding any of these means changing the
  test in the same pull request, where the owner sees it. Not covered: the text of `CLAUDE.md` and of the skills,
  and instruction files of other agents.
- **`.gitignore`:** local settings, keys and certificates, heavy media.
- **Licences and notices:** corrected font licence files, [THIRD_PARTY_NOTICES.md](../../THIRD_PARTY_NOTICES.md), a
  factual "Licence and ownership" section in the README that adds no terms.

## Owner actions

In order of priority. None costs money; each is reversible.

**O1. Pull requests.** First step **done**: Settings → General → Features → **Pull requests** is ticked again and
pull request creation is still limited to collaborators (checked on 2026-12-18; pull request 6 was merged on
2026-12-14). Still open:
- Settings → General → Pull Requests: keep **Allow merge commits** and untick squash and rebase merging, so `main`
  keeps the branch commits that documents, `.git-blame-ignore-revs` and the docs test's history check cite (a
  squashed branch is deleted on merge and its commits are lost). Set the default merge commit message to
  **Pull request title and description**: the description then becomes public history in the merge commit, which
  is why the pull request template asks for no personal data, session links or mentions. Checked on 2026-12-18:
  all three merge methods are still allowed and the message is still the default one.

**O2. Rules.** Not done (checked on 2026-12-18: one ruleset, unchanged since it was created). Settings → Rules →
Rulesets. To add a ruleset, as GitHub's
[documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
describes it: **New ruleset** → **New branch ruleset** (or **New tag ruleset**); type a name under "Ruleset name";
click **Disabled** and select the active enforcement status; leave the "Bypass list" empty unless a step below says
otherwise; under "Target branches" (or "Target tags") select **Add a target** and choose what the ruleset covers;
under "Branch protections" (or "Tag protections") tick the rules; save. To change an existing ruleset, open it from
the same page.
- Keep `FAE-MAIN-PROTECTION`. Add a second branch ruleset whose target is the default branch, with **no bypass
  list** and the rules **Restrict deletions** and **Block force pushes**, so not even an administrator token (which
  the agents use) can rewrite `main`.
- Require the status checks `static-and-unit`, `unit-heavy`, `integration-render` and `secret-scan` on `main`
  (`unit-heavy` only once the workflow on `main` has that job), after pull request 7 is merged: pull
  requests are back and CI passed on every head of that pull request it finished on (five since
  2026-12-15), but the workflow on `main` has no `secret-scan` job until then, and a pull request based on such a
  `main` would wait for a check that never reports. Until checks are required GitHub merges whatever their state:
  pull request 9 was merged on 2026-12-15 at 20:04:02 UTC while the two CI runs then on its head were unfinished;
  both ended as failures two seconds later with no job listed, and a third run on the same commit, started at
  20:04:19, passed (read on 2026-12-18). Never require `draft-film` (it runs only when dispatched), a future delivery
  job or the Graphify review: a skipped required check counts as passing, and Graphify is a third-party check. Keep
  auto-merge off: it would merge before the Graphify review is read.
- In `FAE-MAIN-PROTECTION`, allow the merge method **merge** only (`allowed_merge_methods: ["merge"]`); this
  narrows the rule and weakens nothing.
- Checked on 2026-12-18: `FAE-MAIN-PROTECTION` still lists the repository-admin role as an "always" bypass, and the
  agents' token can use it (`current_user_can_bypass: always`). The second ruleset above blocks deletion and force
  pushes only, so what keeps agents from pushing to `main` directly is the working rules in CLAUDE.md, not a GitHub
  rule. Optional: add "Require a pull request before merging" to the no-bypass ruleset to make it a GitHub rule as
  well (agents already change `main` only through pull requests).
- Bypass mode (finding C-02): open `FAE-MAIN-PROTECTION` → **Bypass list**; to the right of **Always allow** on the
  repository-admin entry, open the menu and choose **For pull requests only**. GitHub's
  [ruleset documentation](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/creating-rulesets-for-a-repository)
  says such an actor "is now required to open a pull request to make changes" and "can then choose to bypass any
  branch protections and merge that pull request". So a direct push to `main` with an administrator token stops,
  while a rule in this ruleset (required checks included) can still be skipped when merging: a rule binds the
  owner's account, and so the agents, only in a ruleset with no bypass list. Do this only while pull requests are
  enabled (O1); with them disabled nothing could change `main`.
- Signatures (finding C-13): tick the rule **Require signed commits** in a ruleset on `main`. Checked on 2026-12-18:
  339 of the 340 commits on `main` and all 97 commits of pull request 7 have a verified signature (agent sessions
  sign with an SSH key, GitHub signs the merges it makes); the one unsigned commit, `a6f82aa`, is already on `main`
  and is not checked again. GitHub's
  [rule description](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-rulesets/available-rules-for-rulesets#require-signed-commits)
  says the commits a pull request brings in are checked as well, so one unsigned commit on a branch blocks its merge
  until that commit is re-signed, which rewrites the branch. Optional for that reason.
- Optional (finding C-11): a branch ruleset whose target is the pattern `claude/**`, with **Block force pushes** only
  (leave **Restrict deletions** unticked, so merged branches are still removed); and, before the first release, a tag
  ruleset that targets all tags with **Restrict creations**, **Restrict updates** and **Restrict deletions**, the
  repository-admin role in its bypass list so that the owner can still tag a release (the agents' token has that
  role too, so for them this rule is a working rule, not a barrier).
- Requiring code-owner review would stop agent merges, because the agents act under the owner's account; leave it off
  unless that is wanted.

**O3. Security settings.** Not done (checked on 2026-12-18: push protection, non-provider patterns and validity
checks off; private vulnerability reporting off; CodeQL default setup not configured). Settings → Advanced Security
(Code security):
- Secret Protection → **Push protection: on**; also non-provider patterns and validity checks if offered.
- **Private vulnerability reporting: on** (SECURITY.md points to it).
- CodeQL analysis → **Default** setup (free for public repositories; also analyses the workflow).

**O4. Actions.** Unknown: an agent session still cannot read any of these settings (checked on 2026-12-18), so only
the owner can tell whether they are set. Settings → Actions → General:
- Actions permissions: allow only actions created by GitHub, and require full-length commit SHA pinning if offered.
- Fork pull request workflows: require approval for all external contributors.
- Workflow permissions: **Read repository contents and packages**; untick "Allow GitHub Actions to create and approve
  pull requests".
- Artifact and log retention: 7 days or less.

**O5. Public artifacts.** Done for the draft films. The `draft-film` job uploads its QC report only since 2026-12-22,
and `tests/ci-workflow.test.ts` keeps it so. Read on 2026-12-22: the repository has 88 artifacts, all `draft-smoke`
(draft stills and logs); every draft film has expired. Still the owner's: whether a film may ever be a public artifact.
Until then none is, and the `delivery` job uploads the film from a private repository only.

**O6. Account and apps.** The e-mail step is not in effect yet; the rest cannot be read from an agent session.
- GitHub Settings → Emails: tick "Keep my email addresses private" and "Block command line pushes that expose my
  email", so web merges stop adding the personal address to public commits. Checked on 2026-12-18: the test merge
  commit GitHub made for pull request 7 that day still has the personal address as its author, and `main` has 9
  commits with it (the audit counted 6 on `main` and the test merge of pull request 6; the merges of pull requests
  6, 8 and 9 came after it).
- Two-factor authentication with a passkey or security key; review SSH keys, personal access tokens (fine-grained,
  expiring) and authorized OAuth apps; turn on vigilant mode (Settings → SSH and GPG keys).
- Settings → Integrations → Applications: give the Claude, Sentry and Graphify apps access to this repository only,
  with the least permissions they need; check whether Graphify's review invitation links grant access without
  workspace membership.
- Repository Settings → Collaborators, Deploy keys and Webhooks: expect none that you do not recognise.

**O7. Branches.** Done (2026-12-14): the owner deleted the three fully merged branches
`claude/appearance-cache-key-179724009919926`, `claude/architecture-reorganization` and
`claude/character-visual-system`. Checked on 2026-12-18: the remote has `main` and the session branch only (the two
branches of the autofix pull requests 8 and 9 are gone too). Merged branches are deleted automatically
(`delete_branch_on_merge: true`).

**O8. What should be public.** Open (checked on 2026-12-18: the ARCHIVE 002 and 003 project folders, 4 files each,
are on `main`; no owner brief is committed). Decide whether owner briefs, unreleased scripts and specs (ARCHIVE 002
and 003) should stay in a public repository. Options: keep them public; move unreleased creative material to a
private companion repository; or make this repository private again. What GitHub's terms let GitHub and other users
do with a public repository, whatever its licence, is under [Licence options](#licence-options-owners-decision);
copies made while it is public cannot be recalled.

## Licence options (owner's decision)

The repository has no licence. Nothing in this audit adds or changes legal terms. The options, for the owner to
choose from (nothing is applied without explicit approval):

| Option | Effect | Notes for this repository |
|---|---|---|
| No licence (today) | Others get no permission beyond GitHub's terms (below) | Simple; outside contributions have no licence to come in under |
| MIT or Apache-2.0 | Permissive; Apache-2.0 adds an explicit patent grant | No conflict with the Blender scripts or the GPL MPFB add-on, which is not redistributed |
| GPL-3.0 or AGPL-3.0 | Copyleft; AGPL also covers use over a network | Matches Blender's licence for the scripts that run inside it |
| Source-available (for example PolyForm Noncommercial, BUSL) | Readable, restricted use | The Blender scripts (47 files importing `bpy`) and `mpfb_gen.py` might need to be licensed separately under GPL-3.0-or-later |
| Copyright-holder line ("Copyright © 2026 <name>. All rights reserved.") | States ownership | The holder's name is the owner's choice; nothing personal is added without it |

**What GitHub's terms grant, whatever licence is chosen.** A licence file decides what others may do beyond GitHub's
terms; the grants below are made by the terms themselves ("You grant us and other Users the licenses in Sections
D.4–D.8", D.3). The
[GitHub Terms of Service](https://docs.github.com/en/site-policy/github-terms/github-terms-of-service) (effective
27 April 2026; sections D, E and J read on 2026-12-18) say:

- **To GitHub and its affiliates (D.4):** the right to "store, host, archive, parse, display, and make copies of Your
  Content as necessary to provide, develop, and improve the Service, including by training AI Features, and for the
  purpose of training, developing, and improving artificial intelligence and machine learning models and
  technologies of our Affiliates". The terms' definitions name Microsoft as an affiliate.
- **To other GitHub users (D.5):** for a public repository, "a nonexclusive, worldwide license to use, display,
  perform and reproduce (by forking) Your Content through the Service as permitted by GitHub's functionality". The
  terms grant them no more than that: GitHub's page on
  [licensing a repository](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/licensing-a-repository)
  says that without a licence nobody else may reproduce, distribute or create derivative works from the code.
- **For how long (D.3):** these licences "end when you remove Your Content, unless other Users have forked it".
- **No opt-out for public content (J.3):** the account setting that stops training on what a user enters into
  GitHub's AI features and gets out of them "does not apply to the license granted in Sections D.4-D.8 or to any
  Content that does not constitute Input or Output (including Content stored in public repositories)".
- **Third parties (D.8):** the terms say that, "Unless specifically set forth herein," they "do not restrict lawful
  access to or use of the contents of public repositories by third parties, or by GitHub or its Affiliates".
- **Private repositories (E.2, E.3):** their contents are treated as confidential and are not used to develop or
  improve the service, except what the owner gives an AI feature as input.

These grants come from the terms, not from a licence file. So no option in the table keeps the scripts, story rules,
Visual Bible or code out of the model training D.4 allows, or stops other users from forking the repository. The terms
name two things that limit these grants: a private repository's contents are confidential and not otherwise used to
develop or improve the Service (E.2, E.3; see O8), and the licences end when the content is removed, unless it was
forked (D.3). They do not say what happens to copies or models made while the repository was public; the licensing
page notes that forks and local copies made then still exist after it is made private. How these sections apply here
is a question for legal advice.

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
- **Personal e-mail address in existing commits** (finding 17; 9 on `main` by 2026-12-18): stays unless history is
  rewritten, and each merge made on GitHub adds one until the O6 e-mail step is done.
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
