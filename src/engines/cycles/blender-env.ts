/**
 * The Blender environment of FAE (config/blender.json, docs/BLENDER_ENVIRONMENT.md): which exact Blender version each
 * role runs on, and where each pinned install comes from.
 *
 * Roles:
 *  - production: Cycles shots, parity, the reference library and identity assets. Every recorded Cycles output was
 *    made with this version, so changing it is a re-baseline (a reviewed change, never an automatic upgrade).
 *  - generation: internal Stage 2 (global stage 3) character generation (the body generator).
 *
 * `findBlender` resolves a role to its pinned version. Installing a newer Blender next to it changes nothing until
 * this file says so.
 */
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';

const Version = z.string().regex(/^\d+\.\d+\.\d+$/);

export const BLENDER_ROLES = ['production', 'generation'] as const;
export type BlenderRole = (typeof BLENDER_ROLES)[number];

export const BlenderEnvConfig = z
  .object({
    $comment: z.string().optional(),
    schema: z.literal('1.0.0'),
    installs: z.record(
      Version,
      z
        .object({
          archive: z.string(),
          url: z.string().url().startsWith('https://download.blender.org/release/'),
          sha256: z.string().regex(/^[0-9a-f]{64}$/),
          dir: z.string(),
        })
        .strict(),
    ),
    roles: z.object({ production: Version, generation: Version }).strict(),
  })
  .strict()
  .superRefine((c, ctx) => {
    for (const [role, v] of Object.entries(c.roles)) if (!c.installs[v]) ctx.addIssue({ code: 'custom', message: `role ${role} names ${v}, which has no install record` });
  });
export type BlenderEnvConfig = z.infer<typeof BlenderEnvConfig>;

const CONFIG = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..', '..', '..', 'config', 'blender.json');

export function loadBlenderEnv(file = CONFIG): BlenderEnvConfig {
  return BlenderEnvConfig.parse(JSON.parse(fs.readFileSync(file, 'utf8')));
}

/** The pinned version and install of a role. */
export function blenderForRole(role: BlenderRole, env: BlenderEnvConfig = loadBlenderEnv()) {
  const version = env.roles[role];
  return { role, version, ...env.installs[version]! };
}
