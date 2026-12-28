/**
 * Public interface of the story engine (contract: see manifest.ts). Other areas import from here only.
 */
export { manifest } from './manifest.js';
export { generateStory, conceptMatrix, type StoryCandidate, type StoryResult } from './engine.js';
export { generateProject, analyzeTopic } from './generator.js';
export { validateSpec } from './validate.js';
export { locomotionIssues } from './locomotion.js';
export { countWords, type Issue } from './text.js';
export { critiqueSpec, type Critique } from './critique.js';
export { renderScript } from './script.js';
export { identityIssues, parseProjectId, endCardText } from './identity.js';
export { soundPictureIssues } from './sound-picture.js';
export { composeFilm as composeStory, speakable } from './composer.js';
export { STRUCTURES, rankStructures, type Structure } from './structures.js';
export { WORLDS, pickWorld, type World } from './worlds.js';
export { modelFromEnv, refineNarration, isLocalUrl, type Proposal } from './llm.js';
