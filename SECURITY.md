# Security policy

## Reporting a vulnerability

Report security problems **privately**, through GitHub's private vulnerability reporting: open the repository's
**Security** tab and choose **Report a vulnerability**. Please do not describe a vulnerability in a commit, a pull
request or any other public place.

If the **Report a vulnerability** button is not shown, private reporting has not been switched on yet. In that case
contact the repository owner through their GitHub profile, say only that you have a security report, and wait for
a private channel before sharing any details.

Useful details: the affected file or command, the commit you tested, steps to reproduce, and what an attacker could
achieve. Reports are handled on a best-effort basis; there is no bug bounty.

## Supported versions

Only the `main` branch is maintained. There are no releases yet.

## Scope

In scope: the code, scripts, CI workflow and configuration in this repository, and the way it downloads and verifies
third-party material (npm packages, models, fonts and other resources pinned by hash).

Out of scope: vulnerabilities in third-party tools themselves (Node.js, npm packages, ffmpeg, Blender, Chromium),
which should go to their maintainers, and anything that needs access to the owner's accounts.

## How the project handles secrets

- CI uses no secrets and only a read-only job token. External services that would need keys are stubs that refuse
  to run without the owner's explicit approval.
- Credentials are never committed. `tests/repo-hygiene.test.ts` (part of `npm run check`) and a gitleaks scan in CI
  reject credential-shaped strings, key files, local settings files and machine-local paths.
- If you find a credential in this repository or its history, report it as above; it will be revoked, not only
  deleted.

The full audit, the safeguards in place and the remaining risks are in
[docs/security/PUBLIC_REPOSITORY_SECURITY.md](docs/security/PUBLIC_REPOSITORY_SECURITY.md).
