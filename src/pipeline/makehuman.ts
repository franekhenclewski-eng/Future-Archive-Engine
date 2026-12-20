/**
 * Where the MakeHuman assets are: FAE_MAKEHUMAN_DIR, else assets/cache/makehuman in the checkout
 * (scripts/fetch-makehuman.sh fetches them there). A module of its own so that a production's preflight and its
 * character preparation can name the directory without loading the appearance runner (src/pipeline/appearance.ts),
 * which no production reaches (tests/architecture-production.test.ts).
 */
import path from 'node:path';
import { paths } from '../core/paths.js';

export const makehumanRoot = () => process.env.FAE_MAKEHUMAN_DIR ?? path.join(paths.root, 'assets', 'cache', 'makehuman');
