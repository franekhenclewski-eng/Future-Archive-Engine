/**
 * The selected frames of a shot that drew differently from their record (`render --frames a-b`), kept from the moment
 * they are found until the shot is finished: its file encoded and verified, its record made. A render that ends in between
 * (the page is gone, the disk is full, the encoder fails) has replaced the frames it compared with, so nothing can find
 * the difference again. The retry of the run reads it here; when the run fails, the next one does, from the run state:
 * the render stage then does not reuse the older file of that shot, and the finished shot names the frames.
 */
import { saveState, type PipelineState } from '../state.js';
import type { ShotRenderRequest } from './types.js';

/** The frames that an unfinished render of this shot found to draw differently. Those of another shot key say nothing about it. */
export function unfinishedDifference(state: PipelineState, quality: string, shotId: string, key: string): number[] | undefined {
  const open = state.unfinishedDifferences?.[`${quality}/${shotId}`];
  return open && open.key === key ? open.frames : undefined;
}

/** The record of one shot render: what an earlier render left open, what this one finds, and that the shot is finished. */
export function openNondeterminism({ ctx, shotId, key, log }: Pick<ShotRenderRequest, 'ctx' | 'shotId' | 'key' | 'log'>) {
  const { state, opts } = ctx;
  const slot = `${opts.quality}/${shotId}`;
  return {
    frames: () => unfinishedDifference(state, opts.quality, shotId, key),
    found(frames: number[]) {
      (state.unfinishedDifferences ??= {})[slot] = { key, frames };
      try {
        saveState(state);
      } catch (e) {
        // a retry of this run still has it
        log.warn('the run state could not be written: if the run fails, the next one does not know that frames drew differently', { shot: shotId, frames, error: (e as Error).message });
      }
    },
    /** the render stage saves the state with the shot's record */
    finished() {
      if (state.unfinishedDifferences) delete state.unfinishedDifferences[slot];
    },
  };
}
