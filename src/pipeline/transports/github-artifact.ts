/**
 * `github-artifact`: the CI delivery (the `delivery` job of .github/workflows/ci.yml, a manual dispatch). The package is
 * built on the runner and the workflow uploads it as a workflow artifact; this transport says which files go, and the
 * workflow's upload steps match it:
 *
 *  - a private repository: the whole package (the film, its preview and poster, the reports, the manifest);
 *  - a public repository: only the package's manifest.json and qc-report.json. A workflow artifact of a public
 *    repository can be downloaded by anyone signed in to GitHub, so the film is not uploaded there: the delivery is
 *    recorded BLOCKED (public repository) and carries no film (docs/production/adr/ADR-041-delivery-transports.md).
 *
 * The workflow passes the repository's visibility as FAE_REPOSITORY_PRIVATE (`true` or `false`, from the event's
 * repository); anything but `true` is public. The artifact's id, URL and digest exist only after the upload: they are
 * recorded by `fae catalogue receipt` from the upload step's outputs, or by scripts/fetch-delivery-artifact.sh, which
 * downloads the artifact, compares its digest and re-checks every file (the retrieval steps of
 * docs/production/SCENARIO_H.md).
 */
import { storedPath } from '../catalogue.js';
import { packageFiles } from '../deliver.js';
import { isCi } from './local.js';
import type { DeliveryTransport, StagedFile } from './types.js';

/** The files of a package that a public repository's artifact may carry: what was made and checked, never the film. */
export const PUBLIC_ARTIFACT_FILES = ['manifest.json', 'qc-report.json'] as const;

/** Whether the workflow said the repository is private (FAE_REPOSITORY_PRIVATE=true); unset or anything else is public. */
export const repositoryIsPrivate = (env: NodeJS.ProcessEnv) => env.FAE_REPOSITORY_PRIVATE?.trim() === 'true';

/** The run's id and page, from the runner's environment (GITHUB_RUN_ID, GITHUB_SERVER_URL, GITHUB_REPOSITORY). */
function runLocation(env: NodeJS.ProcessEnv): { workflowRunId?: number; url?: string } {
  const id = Number(env.GITHUB_RUN_ID);
  const runId = Number.isSafeInteger(id) && id > 0 ? id : undefined;
  const server = env.GITHUB_SERVER_URL?.trim();
  const repo = env.GITHUB_REPOSITORY?.trim();
  const url = runId && server && repo && /^https:\/\/[^\s/]+$/.test(server) && /^[\w.-]+\/[\w.-]+$/.test(repo) ? `${server}/${repo}/actions/runs/${runId}` : undefined;
  return { ...(runId ? { workflowRunId: runId } : {}), ...(url ? { url } : {}) };
}

export const githubArtifact: DeliveryTransport = {
  id: 'github-artifact',
  where: 'ci',
  available(ctx, target) {
    if (target) return { ok: false, reason: `github-artifact takes no target, not ${target}` };
    if (!isCi(ctx.env)) return { ok: false, reason: 'github-artifact runs in the CI delivery job only (GITHUB_ACTIONS=true): dispatch the ci workflow with delivery=true' };
    return { ok: true };
  },
  // a workflow artifact has no per-file limit that a short film reaches (the repository's storage quota applies)
  maxFileBytes: () => 'unknown',
  async stage(version, pkgDir, _opts, ctx) {
    const all = packageFiles(pkgDir);
    const priv = repositoryIsPrivate(ctx.env);
    const chosen = priv ? all : all.filter((f) => (PUBLIC_ARTIFACT_FILES as readonly string[]).includes(f.name));
    const files: StagedFile[] = chosen.map((f) => ({ name: f.name, file: f.file, sha256: f.sha256, bytes: f.bytes }));
    const run = runLocation(ctx.env);
    const blocked = priv ? undefined : 'public repository';
    return {
      transport: 'github-artifact',
      dir: pkgDir,
      files,
      refused: priv
        ? []
        : all.filter((f) => !chosen.includes(f)).map((f) => ({ name: f.name, bytes: f.bytes, reason: 'BLOCKED (public repository): a public workflow artifact is downloadable by anyone signed in' })),
      location: {
        path: storedPath(pkgDir),
        ...run,
        note: priv
          ? 'the workflow uploads the whole package as an artifact (private repository); the artifact id and digest come from the upload step'
          : 'BLOCKED (public repository): the workflow uploads only manifest.json and qc-report.json; the film is not delivered by this transport',
      },
      ...(blocked ? { blocked } : {}),
      next: [
        priv
          ? 'the upload step of the delivery job uploads the package; its outputs give the artifact id, URL and digest'
          : 'the upload step of the delivery job uploads manifest.json and qc-report.json only (no film: public repository)',
        `retrieval: scripts/fetch-delivery-artifact.sh <run id> <new empty directory>   (downloads, compares the digest, re-checks every file)`,
        `then: fae catalogue receipt ${version.project} v${version.version} --delivery=<id> --state=${priv ? 'automated --manifest-verified --decode-ok' : 'failed --evidence="BLOCKED (public repository)"'} …`,
      ],
    };
  },
};
