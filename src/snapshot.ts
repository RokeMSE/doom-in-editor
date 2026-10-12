// The user's real code for the lines the game draws over. Pure logic only; the VS Code side
// lives in editorRenderer.ts.

export interface Snapshot {
  uri: string;
  startLine: number;
  /** Original text of each line in the block. */
  lines: string[];
}

/** Picks which lines the game occupies: from the first visible line, without running past the end of the file. */
export function chooseBlock(firstVisibleLine: number, docLineCount: number, maxRows: number): { startLine: number; lineCount: number } {
  const lineCount = Math.min(maxRows, docLineCount);
  const startLine = Math.max(0, Math.min(firstVisibleLine, docLineCount - lineCount));
  return { startLine, lineCount };
}

/**
 * True when every line is mostly frame characters (braille or block elements), i.e. the buffer still
 * holds a game frame rather than code.
 */
export function looksLikeFrame(lines: string[]): boolean {
  if (lines.length === 0) return false;
  return lines.every((line) => {
    let drawn = 0;
    for (let i = 0; i < line.length; i++) {
      const code = line.charCodeAt(i);
      if ((code >= 0x2800 && code <= 0x28ff) || (code >= 0x2580 && code <= 0x259f)) drawn++;
    }
    return drawn > 0 && drawn * 2 > line.length;
  });
}

function matchesAt(docLines: string[], block: string[], at: number): boolean {
  if (at < 0 || at + block.length > docLines.length) return false;
  for (let i = 0; i < block.length; i++) if (docLines[at + i] !== block[i]) return false;
  return true;
}

/**
 * Where `block` (the exact lines the game last wrote) sits in the document: at `hint` if it is
 * still there, otherwise wherever it moved to, or -1 if it is no longer intact anywhere.
 * The game must never write by line number alone; other edits can shift or alter the block.
 */
export function findBlock(docLines: string[], block: string[], hint: number): number {
  if (block.length === 0) return -1;
  if (matchesAt(docLines, block, hint)) return hint;
  for (let at = 0; at + block.length <= docLines.length; at++) {
    if (docLines[at] === block[0] && matchesAt(docLines, block, at)) return at;
  }
  return -1;
}

/** True when any line still looks like part of a game frame. */
export function hasFrameLines(docLines: string[]): boolean {
  return docLines.some((line) => looksLikeFrame([line]));
}

/**
 * Start of the only run of exactly `count` consecutive frame-looking lines, or -1 when there is no
 * such run or more than one. Used after a crash, when the frame's exact text is not known.
 */
export function findFrameRun(docLines: string[], count: number): number {
  let found = -1;
  let runStart = -1;
  for (let i = 0; i <= docLines.length; i++) {
    const frame = i < docLines.length && looksLikeFrame([docLines[i]]);
    if (frame && runStart < 0) runStart = i;
    if (!frame && runStart >= 0) {
      if (i - runStart === count) {
        if (found >= 0) return -1;
        found = runStart;
      }
      runStart = -1;
    }
  }
  return found;
}
