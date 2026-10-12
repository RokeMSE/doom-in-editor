import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chooseBlock, findBlock, findFrameRun, hasFrameLines, looksLikeFrame } from '../src/snapshot.ts';

test('chooseBlock starts at the first visible line when the file is long enough', () => {
  assert.deepEqual(chooseBlock(6, 200, 40), { startLine: 6, lineCount: 40 });
});

test('chooseBlock slides up when there are too few lines below the first visible one', () => {
  assert.deepEqual(chooseBlock(70, 80, 40), { startLine: 40, lineCount: 40 });
});

test('chooseBlock uses the whole file when it is shorter than the block', () => {
  assert.deepEqual(chooseBlock(3, 12, 40), { startLine: 0, lineCount: 12 });
});

test('looksLikeFrame recognises rows of braille', () => {
  assert.equal(looksLikeFrame(['⣿⠀⡇', '⠀⠀⠀']), true);
});

test('looksLikeFrame rejects ordinary code, blank lines and an empty block', () => {
  assert.equal(looksLikeFrame(['def main():', '    pass']), false);
  assert.equal(looksLikeFrame(['', '']), false);
  assert.equal(looksLikeFrame([]), false);
});

test('looksLikeFrame rejects code that merely mentions a braille character', () => {
  assert.equal(looksLikeFrame(['spinner = "⠋⠙⠹"  # progress frames']), false);
});

test('looksLikeFrame recognises rows of block characters, with braille padding rows', () => {
  assert.equal(looksLikeFrame(['█▌▘▀', '▄▟██', '⠀⠀⠀⠀']), true);
});

const FRAME = ['⣿⠁⡇', '⠀⣀⠀', '⠑⠑⠑'];

test('findBlock returns the hinted position when the block is still there', () => {
  assert.equal(findBlock(['a', ...FRAME, 'b'], FRAME, 1), 1);
});

test('findBlock follows the block when lines were added or removed above it', () => {
  assert.equal(findBlock(['a', 'new', 'new', ...FRAME, 'b'], FRAME, 1), 3);
  assert.equal(findBlock([...FRAME, 'b'], FRAME, 1), 0);
});

test('findBlock reports -1 when the block was altered or does not fit', () => {
  assert.equal(findBlock(['a', FRAME[0], 'edited', FRAME[2], 'b'], FRAME, 1), -1);
  assert.equal(findBlock(['a', FRAME[0]], FRAME, 1), -1);
  assert.equal(findBlock(['a'], [], 0), -1);
});

test('findFrameRun finds the single run of frame lines of the right length', () => {
  assert.equal(findFrameRun(['code', 'more', ...FRAME, 'tail'], 3), 2);
});

test('findFrameRun refuses when there is no run, the wrong length, or more than one', () => {
  assert.equal(findFrameRun(['code', 'more'], 3), -1);
  assert.equal(findFrameRun(['code', FRAME[0], FRAME[1], 'tail'], 3), -1);
  assert.equal(findFrameRun([...FRAME, 'code', ...FRAME], 3), -1);
});

test('hasFrameLines spots any leftover frame line', () => {
  assert.equal(hasFrameLines(['code', FRAME[1], 'code']), true);
  assert.equal(hasFrameLines(['code', '', 'x = "⠋"  # one braille char in code']), false);
});
