/**
 * Where the MakeHuman assets are: FAE_MAKEHUMAN_DIR, else assets/cache/makehuman in the checkout
 * (scripts/fetch-makehuman.sh fetches them there). A module of its own so that a production's preflight and its
 * character preparation can name the directory without loading the appearance runner (src/pipeline/appearance.ts),
 * which no production reaches (tests/architecture-production.test.ts).
 */
import { characterSystem as cs } from '../engines/character/index.js';

/** Declared beside the key of the files a body is built from (src/engines/character/system/generation-inputs.ts). */
export const makehumanRoot = cs.makehumanRoot;
