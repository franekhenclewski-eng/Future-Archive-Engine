/**
 * Reference measurements of the cinematic identities, as the pipeline and the command line import them. The loader is
 * the character engine's (src/engines/character/measurements.ts): the locomotion plan needs the measured legs, and an
 * engine never imports the pipeline.
 */
export { MEASUREMENTS_FILE, MeasurementsFile, ReferenceMeasurements, loadMeasurements, referenceMeasurements, staleMeasurements } from '../engines/character/index.js';
