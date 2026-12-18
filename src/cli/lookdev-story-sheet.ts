/**
 * The contact sheet of `lookdev-story` (src/cli/lookdev-story.ts): one still per shot, each with its label, tiled
 * with FFmpeg. A label is free text from the spec (story.intent): drawtext reads each from its own private file
 * (withLabelFiles, drawtextFromFile), never from the filtergraph, so a quote, `%`, `\` or text shaped like a filter
 * option is drawn exactly as written.
 */
import { drawtextFromFile, ffmpeg, withLabelFiles } from '../lib/media/ffmpeg.js';

export interface StorySheetLayout {
  /** Width and height of one tile, in pixels: the frames' own aspect ratio (each frame is scaled to the tile; lookdev-story's
   * stills are 9:16 at every quality, and so are its 270x480 tiles). */
  width: number;
  height: number;
  /** Tiles per row. */
  cols: number;
  /** The font drawtext draws the labels with. */
  font: string;
}

/**
 * The filtergraph: tile i is input i scaled to the tile, with the label read from labelFiles[i]. A single tile is the
 * sheet itself (FFmpeg's xstack needs two inputs or more; a spec may have one shot).
 */
export function storySheetGraph(labelFiles: readonly string[], { width, height, cols, font }: StorySheetLayout): string {
  const n = labelFiles.length;
  const tile = (file: string, i: number) => `[${i}]scale=${width}:${height},${drawtextFromFile(font, file, 'x=8:y=8:fontsize=16:fontcolor=white:box=1:boxcolor=black@0.5')}`;
  if (n === 1) return `${tile(labelFiles[0]!, 0)}[out]`;
  return (
    labelFiles.map((file, i) => `${tile(file, i)}[s${i}]`).join(';') +
    ';' +
    labelFiles.map((_, i) => `[s${i}]`).join('') +
    `xstack=inputs=${n}:layout=${labelFiles.map((_, i) => `${(i % cols) * width}_${Math.floor(i / cols) * height}`).join('|')}:fill=0x111111[out]`
  );
}

/**
 * Write the sheet: `frames[i]` drawn with `labels[i]`. `runFfmpeg` is the FFmpeg call (tests pass one that also
 * records it); the label files are removed when it returns or throws.
 */
export async function writeStorySheet(
  frames: readonly string[],
  labels: readonly string[],
  sheet: string,
  layout: StorySheetLayout,
  runFfmpeg: (args: string[]) => Promise<unknown> = ffmpeg,
): Promise<void> {
  if (frames.length !== labels.length) throw new Error(`a story sheet needs one label per frame (${frames.length} frames, ${labels.length} labels)`);
  if (frames.length === 0) throw new Error('a story sheet needs at least one frame');
  await withLabelFiles([...labels], (labelFiles) =>
    runFfmpeg([...frames.flatMap((f) => ['-i', f]), '-filter_complex', storySheetGraph(labelFiles, layout), '-map', '[out]', '-frames:v', '1', '-q:v', '3', sheet]),
  );
}
