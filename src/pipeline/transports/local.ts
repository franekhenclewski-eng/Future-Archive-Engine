/**
 * `local`: the package is delivered where it is, on the machine that ran FAE (the person's Mac, FAE_OUTPUT_DIR). Nothing
 * is copied; the location is the package directory. Its retrieval check (verify) is automated: the package re-hashed
 * against its manifest and its media decoded in full, on that machine (`fae deliver --verify <dir>`).
 *
 * A package on a cloud container or a CI runner is not on the person's machine, so `local` refuses to run there: a
 * file on a remote filesystem is not a file the person can open.
 */
import { storedPath } from '../catalogue.js';
import { packageFiles, retrievalCheck } from '../deliver.js';
import type { DeliveryTransport, StagedFile } from './types.js';

const set = (v: string | undefined) => !!v && !['', '0', 'false', 'no'].includes(v.trim().toLowerCase());

/** Whether this process runs in a cloud container of an agent session (Claude Code on the web sets CLAUDE_CODE_REMOTE). */
export const isCloudContainer = (env: NodeJS.ProcessEnv) => set(env.CLAUDE_CODE_REMOTE);

/** Whether this process runs on a CI runner (GitHub Actions sets GITHUB_ACTIONS=true). */
export const isCi = (env: NodeJS.ProcessEnv) => env.GITHUB_ACTIONS === 'true';

export const local: DeliveryTransport = {
  id: 'local',
  where: 'local-machine',
  available(ctx, target) {
    if (target) return { ok: false, reason: `local takes no target (it delivers the package where it is), not ${target}` };
    if (isCloudContainer(ctx.env))
      return {
        ok: false,
        reason:
          'this is a cloud container (CLAUDE_CODE_REMOTE is set): a package here is not on the person’s machine. In an agent session use --transport=outbox --target=claude-file; on the Mac run fae there',
      };
    if (isCi(ctx.env)) return { ok: false, reason: 'this is a CI runner (GITHUB_ACTIONS): a package here is not on the person’s machine. CI delivers with --transport=github-artifact' };
    return { ok: true };
  },
  maxFileBytes: () => Number.POSITIVE_INFINITY,
  async stage(version, pkgDir) {
    const files: StagedFile[] = packageFiles(pkgDir).map((f) => ({ name: f.name, file: f.file, sha256: f.sha256, bytes: f.bytes }));
    return {
      transport: 'local',
      dir: pkgDir,
      files,
      refused: [],
      location: { path: storedPath(pkgDir) },
      next: [
        `open the package folder and play ${files.find((f) => f.name.endsWith('.mp4') && !/-preview\.mp4$/.test(f.name))?.name ?? 'the film'}`,
        `fae deliver --verify <the package folder>   (re-hash and decode; records the automated check of this delivery)`,
        `fae catalogue confirm ${version.project} v${version.version} --delivery=<id> --note "what you saw"   (only the person who played it)`,
      ],
    };
  },
  async verify(_delivery, dir) {
    return retrievalCheck(dir);
  },
};
