/**
 * Visual Bible — machine-readable tokens.
 *
 * docs/VISUAL_BIBLE.md is the human document; this file is its enforceable twin.
 * Every module reads style decisions from here so a change of look is a
 * one-file edit. Extend by adding keys — never hard-code colors elsewhere.
 */

export const palette = {
  // Structure — the analog research world
  graphite: '#1a1d21',
  basalt: '#2a2f35',
  concrete: '#6e6f6b',
  concreteLight: '#9c9a92',
  institutionalGreen: '#4f5d52', // lower wall paint
  paperWhite: '#d9d2c3', // aged paper, upper wall paint
  steel: '#7d848b',
  rubber: '#151515',
  expeditionOrange: '#b5562b', // exterior modules, parkas (faded)
  parkaOlive: '#4a4b3a',
  // Light — every hue carries meaning
  sodiumAmber: '#ffb35c', // human practical light: lamps, windows, safety
  phosphorGreen: '#9dffb0', // instruments, measurement, the known
  coldMoon: '#7d9bc4', // exterior, isolation, night
  alarmRed: '#ff3b2f', // danger, alarms, beacons
  anomalyViolet: '#c9b8ff', // the impossible — ONLY used for anomalous phenomena
  snow: '#e8eef5',
  skyTop: '#05070c',
  skyHorizon: '#1b2a3a',
} as const;

export type PaletteKey = keyof typeof palette;

/**
 * Wardrobe tokens (docs/VISUAL_BIBLE.md §7). Worn, desaturated, institutional — never neon, never pure white.
 * Each outfit family has a main colour, a panel/secondary colour and one functional accent.
 */
export const wardrobe = {
  parkaOrange: palette.expeditionOrange,
  parkaOlive: palette.parkaOlive,
  parkaTrim: '#8c8a80',
  biosuit: '#b9bdb5', // off-white coated fabric (kept below 0.75 albedo so it never blows out next to practicals)
  biosuitPanel: '#55707a', // slate-teal reinforcement panels
  biosuitSeal: '#2f3b40',
  hazardTape: '#c49a3c', // dull amber hazard tape (practical, matches sodiumAmber family)
  labCoat: '#cbc6b8',
  sweater: '#3b4048',
  coverall: '#3d4851', // technical uniform, slate navy
  coverallPanel: '#2a3137',
  reflective: '#b9bab2',
  hardHat: '#cfc8b4',
  civilianJacket: '#5a4a3c',
  denim: '#34404e',
  knit: '#7d7466',
  trousers: '#2a2d31',
  boots: '#1c1a18',
  gloveDark: '#26292c',
  gloveNitrile: '#3e5a60',
  visorTint: '#1a2228',
} as const;

export const grade = {
  /** ACES filmic tonemapping exposure baseline. */
  exposure: 1.0,
  saturation: 0.86,
  /** Split-tone: shadows lean cold, highlights lean warm. */
  shadowTint: [0.93, 1.0, 1.08] as [number, number, number],
  highlightTint: [1.05, 1.0, 0.94] as [number, number, number],
  contrast: 1.06,
  vignette: 0.32,
  grain: 0.055,
  chromaticAberration: 0.0012,
  bloom: { strength: 0.32, radius: 0.42, threshold: 0.9 },
} as const;

export const typography = {
  caption: { font: 'Inter', file: 'Inter-SemiBold.otf', size: 64, outline: 4, shadow: 0, color: '#F2EEE6' },
  label: { font: 'JetBrains Mono', file: 'JetBrainsMono-Regular.ttf', size: 30, color: '#D9D2C3' },
  labelBold: { font: 'JetBrains Mono', file: 'JetBrainsMono-Bold.ttf', size: 30, color: '#F2EEE6' },
  title: { font: 'JetBrains Mono', file: 'JetBrainsMono-Bold.ttf', size: 64, color: '#F2EEE6' },
} as const;

/**
 * Safe area for 1080x1920 vertical platforms (Shorts / Reels).
 * Bottom ~22% is covered by titles/descriptions, the right edge by action
 * buttons, the top by the platform header. Captions and labels must stay inside.
 */
export const safeArea = { left: 72, right: 1080 - 150, top: 200, bottom: 1920 - 430 } as const;

/** Lens grammar: allowed focal range (mm) per shot size. Story validation warns outside it. */
export const lensGrammar: Record<string, [number, number]> = {
  'extreme-wide': [14, 28],
  wide: [18, 35],
  'medium-wide': [24, 40],
  medium: [28, 50],
  'medium-close': [35, 65],
  close: [40, 85],
  'extreme-close': [50, 120],
  insert: [40, 120],
  pov: [18, 32],
};

export const pacing = {
  minShot: 1.2,
  maxShot: 7.0,
  hookMaxSeconds: 3.0,
  wordsPerSecond: 2.6, // narration budget (fast documentary delivery)
  minDistinctShotSizes: 4,
} as const;

export const mix = {
  targetLufs: -14,
  truePeakDb: -1.5,
  narrationDb: -3,
  musicDb: -14,
  musicDuckDb: -9, // additional reduction under narration
  ambienceDb: -20,
  sfxDb: -8,
  // a running step against a walking one: it strikes the floor with about twice the force (6 dB), and the shoe is flat and
  // off again sooner, so only the first part of the sound is kept
  runStepDb: 6,
  runStepLength: 0.55,
  sampleRate: 48000,
} as const;

/**
 * Image QC thresholds (8-bit full-range luma, 0 = black, 255 = white, as decoded for QC), measured per shot on
 * the delivered film, outside intentional flashes and fades. The look is low-key on purpose (ARCHIVE 001's
 * darkest readable shots average ~14), so "dark" is a warning; only a shot that is effectively black — dark *and*
 * without any highlight — fails.
 */
export const imageQc = {
  failMeanLuma: 6, // together with failP99Luma: the shot shows nothing (a dark screen insert with bright traces passes)
  failP99Luma: 40,
  minMeanLuma: 11, // below, with no highlight above darkP99Luma: underexposed warning
  darkP99Luma: 150, // a dark frame with a bright screen or practical (p99 above this) still reads
  crushedLuma: 4, // pixels at or below count as crushed black
  maxCrushed: 0.75, // more than this share crushed: shadows swallow the picture
  blownLuma: 252, // pixels at or above count as clipped white
  maxBlown: 0.08, // more than this share clipped (outside flashes): blown out
  minContrast: 22, // p95 − p5 below: flat, muddy image
} as const;

/**
 * Shot QC (src/engines/qc/shot-qc.ts, docs/SHOT_QC.md): per-frame and frame-to-frame detectors on a shot's own
 * frames, in 8-bit luma code values unless stated. Calibrated on the reference renders listed in docs/SHOT_QC.md;
 * the frame-level exposure limits are imageQc's.
 */
export const shotQc = {
  blankStd: 0.5, // a frame whose luma standard deviation is below this shows nothing (blank / uniform)
  glitchMad: 24, // mean |Δ| to both neighbours above this while the neighbours agree (< glitchMad / 3): a corrupt frame
  frozenMad: 0.05, // consecutive frames closer than this while the shot moves (median mean |Δ| > frozenMoving): duplicated
  frozenMoving: 0.5,
  maxJumpEv: 0.3, // mean-luma change between consecutive frames, stops: an exposure / brightness jump
  maxShimmer: 1.5, // RMS frame-to-frame change of the spatial high-pass in smooth pixels: flicker / crawl / denoiser shimmer
  smoothGradient: 3, // a pixel is "smooth" when the gradient of the 3×3-blurred luma is below this (in both frames)
  popLuma: 8, // a 16×16-tile mean that goes this far into a frame and back out of it while its neighbours stay still: popping
  popRatio: 4, // … and at least this many times the median tile's impulse
  fireflyExcess: 80, // a pixel this far above its 3×3 median and above fireflyMin: an isolated firefly
  fireflyMin: 200,
  maxFirefliesPerMp: 40, // fireflies per megapixel per frame
  maxGrain: 2.5, // RMS high-pass residual in smooth regions: visible noise (Cycles undersampling, in-scatter jitter)
  minSharpness: 12, // variance of the Laplacian in the sharpest tile below this: nothing in frame is in focus
  maxChromaShift: 2.5, // change of mean Lab a*/b* between consecutive frames: a colour shift
  minSilhouette: 0.12, // Michelson luma contrast across a matte's edge below this: the figure does not separate
  magentaShare: 0.002, // share of near-pure magenta pixels (R, B ≥ 230, G ≤ 40): a missing texture or shader
} as const;

/**
 * Camera continuity (src/engines/qc/camera-continuity.ts, docs/production/VISUAL_QC.md): a camera that jumps inside a
 * shot. A step between consecutive frames (position, orientation, field of view) is a finding only when it is above its
 * floor and above `stepRatio` times its reference (the larger of the shot's median step and the median of the `window`
 * steps on either side), so a fast but smooth move is not one: an ease-out dolly starts at three times its mean speed.
 * Floors are speeds (divided by the frame rate); `camera.handheld` and the `post.shake` control add the noise the runtime
 * camera gives them (src/engines/render/runtime/camera.ts). Calibrated on camera samples of the runtime
 * (RuntimeSession.sample, no frame rendered) of testbed shots: the largest testbed dolly step is 0.25 m/s and 1.4°/s;
 * handheld 1 adds at most 0.03 m/s and 1.6°/s, post.shake 1 at most 0.73 m/s and 24°/s. Report-only, not a QC gate.
 */
export const cameraQc = {
  positionFloor: 1.5, // m/s: a jump moves the camera faster than this between two frames (5 cm at 30 fps) …
  rotationFloor: 30, // °/s: … or turns it faster than this (1° at 30 fps) …
  fovFloor: 3, // °/s: … or changes the field of view faster than this (the runtime keeps a shot's lens fixed) …
  stepRatio: 4, // … and the step is more than this many times its reference
  window: 5, // steps on either side of a step whose median is its local reference
  handheldPosition: 0.1, // m/s added to the position floor per unit of camera.handheld
  handheldRotation: 5, // °/s added to the rotation floor per unit of camera.handheld
  shakePosition: 1.5, // m/s added per unit of post.shake, frame by frame
  shakeRotation: 50, // °/s added per unit of post.shake, frame by frame
} as const;

/**
 * Reference library regression check (src/pipeline/reference-library.ts, docs/REFERENCE_LIBRARY.md): how far a new
 * render of a reference scene may drift from its recorded measurements before it counts as a change. Renders of the
 * same commit on the same machine are identical (measured, Part 4), so these limits only absorb cross-machine noise.
 */
export const referenceQc = {
  maxLuminanceDrift: 0.05, // relative change of a region's mean luminance
  maxDeltaE: 2, // CIELAB ΔE76 of a region's mean colour
} as const;

/**
 * Lighting intent (shot.lighting.intent) and subject readability. A dark frame is not a defect when it is meant to
 * be dark and the subject still reads; it is underexposure when the subject region has no contrast or highlight.
 *  - subject window: the head and upper body of the most prominent required character, from the runtime's head
 *    position and on-screen height (wide enough to include the background a silhouette reads against);
 *  - low-key: dark/crushed verdicts are accepted when the window reaches subjectMinHighlight with subjectMinContrast;
 *  - high-key: allows more clipped white (highKeyMaxBlown) before the shot counts as blown;
 *  - insert shots (documents, screens, plates): clipped pixels in the centre area destroy legible detail.
 */
export const lightingQc = {
  subjectMinContrast: 18,
  subjectMinHighlight: 36, // 98th percentile of the subject window
  highKeyMaxBlown: 0.2,
  insertCentre: 0.6, // centre area = this share of width and height
  insertClipLuma: 248, // a document or screen at or above this has lost its texture
  insertMaxClipped: 0.04, // share of the centre area at or above insertClipLuma
} as const;

/**
 * Character presentation: stylised cinematic realism. The procedural faces read well at medium distance and in
 * profile, not in a frontal close-up. A close (or tighter) shot on an uncovered face with the camera within
 * frontalCloseupDeg of the face direction is a validator warning; sealed visors are exempt (the face is covered).
 * Prefer a lost profile, an over-the-shoulder, hands or the object of attention.
 */
export const characterStyle = {
  frontalCloseupDeg: 60,
  closeSizes: ['close', 'extreme-close', 'medium-close'],
  faceCoveringHeadgear: ['helmet-visor'],
} as const;

/** Audio QC: a stretch quieter than this (RMS dBFS per frame) for longer than maxSeconds is dead air. */
export const deadAirQc = { rmsDb: -55, maxSeconds: 1.0 } as const;
