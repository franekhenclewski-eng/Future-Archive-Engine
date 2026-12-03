/** Small shared contracts of the story engine (no imports), used by validate, critique, composer and llm. */

/** A validation or critique finding. Errors block a production; warnings are reported. */
export interface Issue {
  severity: 'error' | 'warning';
  shot?: string;
  message: string;
}

/** Whitespace-separated word count, used for narration budgets. */
export function countWords(s: string) {
  return s.split(/\s+/).filter(Boolean).length;
}
