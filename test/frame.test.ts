import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  BAR_H,
  BLOCK_PALETTE,
  FRAME_H,
  FRAME_W,
  PALETTE,
  VIEW_H,
  colourRuns,
  fitGrid,
  resample,
  splitFrame,
  toAnsiHalfBlocks,
  toBlocks,
  toBraille,
  whitePoint,
  type Image,
} from '../src/frame.ts';

function solid(width: number, height: number, r: number, g: number, b: number): Image {
  const rgb = new Uint8Array(width * height * 3);
  for (let i = 0; i < width * height; i++) rgb.set([r, g, b], i * 3);
  return { width, height, rgb };
}

function setPixel(img: Image, x: number, y: number, r: number, g: number, b: number) {
  img.rgb.set([r, g, b], (y * img.width + x) * 3);
}

test('splitFrame separates the view from the status bar and reorders BGRX to RGB', () => {
  const frame = new Uint8Array(FRAME_W * FRAME_H * 4);
  frame.set([30, 20, 10, 0], 0); // top-left pixel: B, G, R, X
  frame.set([60, 50, 40, 0], VIEW_H * FRAME_W * 4); // first pixel of the bar
  const { view, bar } = splitFrame(frame);
  assert.deepEqual([view.width, view.height], [FRAME_W, VIEW_H]);
  assert.deepEqual([bar.width, bar.height], [FRAME_W, BAR_H]);
  assert.deepEqual([...view.rgb.subarray(0, 3)], [10, 20, 30]);
  assert.deepEqual([...bar.rgb.subarray(0, 3)], [40, 50, 60]);
});

test('fitGrid keeps the 4:3 picture shape when height is the limit', () => {
  // 40 rows = 160 dots tall; view is 320 x (168 * 1.2) so about 254 dots = 127 columns.
  assert.deepEqual(fitGrid(40, 200, FRAME_W, VIEW_H), { rows: 40, cols: 127 });
});

test('fitGrid shrinks rows when width is the limit', () => {
  const { rows, cols } = fitGrid(40, 95, FRAME_W, VIEW_H);
  assert.equal(cols, 95);
  assert.equal(rows, 30);
});

test('resample averages source pixels into each target pixel', () => {
  const img = solid(4, 2, 0, 0, 0);
  setPixel(img, 0, 0, 200, 100, 0);
  setPixel(img, 1, 0, 100, 100, 0);
  setPixel(img, 0, 1, 100, 0, 0);
  setPixel(img, 1, 1, 0, 0, 0);
  const out = resample(img, 2, 1);
  assert.deepEqual([out.width, out.height], [2, 1]);
  assert.deepEqual([...out.rgb], [100, 50, 0, 0, 0, 0]);
});

test('toBraille maps each dot position to the right braille bit', () => {
  const bits = [
    [0, 0, 0x01], [0, 1, 0x02], [0, 2, 0x04], [0, 3, 0x40],
    [1, 0, 0x08], [1, 1, 0x10], [1, 2, 0x20], [1, 3, 0x80],
  ];
  for (const [x, y, bit] of bits) {
    const img = solid(2, 4, 0, 0, 0);
    setPixel(img, x, y, 255, 255, 255);
    const { lines } = toBraille(img);
    assert.equal(lines[0], String.fromCharCode(0x2800 + bit), `dot ${x},${y}`);
  }
});

test('toBraille renders black as blank cells and white as full cells', () => {
  assert.equal(toBraille(solid(4, 4, 0, 0, 0)).lines[0], '⠀⠀');
  assert.equal(toBraille(solid(4, 4, 255, 255, 255)).lines[0], '⣿⣿');
});

test('toBraille shows mid-brightness as a partial dot pattern', () => {
  const ch = toBraille(solid(2, 4, 128, 128, 128)).lines[0].charCodeAt(0) - 0x2800;
  const dots = ch.toString(2).replace(/0/g, '').length;
  assert.ok(dots > 1 && dots < 7, `expected a partial fill, got ${dots} dots`);
});

test('toBraille tints a cell by its hue, ignoring how dark it is', () => {
  const red = PALETTE.findIndex((c) => c[0] > 200 && c[1] < 90 && c[2] < 90);
  assert.ok(red >= 0, 'palette has a red');
  assert.equal(toBraille(solid(2, 4, 255, 0, 0)).colours[0], red);
  assert.equal(toBraille(solid(2, 4, 90, 0, 0)).colours[0], red);
});

test('toBraille gives blank cells the colour of the cell before them', () => {
  const img = solid(4, 4, 0, 0, 0);
  for (let y = 0; y < 4; y++) for (let x = 0; x < 2; x++) setPixel(img, x, y, 255, 0, 0);
  const { colours } = toBraille(img);
  assert.equal(colours[1], colours[0]);
});

test('colourRuns merges neighbouring cells of one colour into a single run', () => {
  const colours = Uint8Array.from([3, 3, 3, 5, 5, 3]);
  const runs = colourRuns(colours, 2, 3);
  assert.deepEqual(runs[3], [
    { row: 0, start: 0, end: 3 },
    { row: 1, start: 2, end: 3 },
  ]);
  assert.deepEqual(runs[5], [{ row: 1, start: 0, end: 2 }]);
  assert.equal(runs.length, PALETTE.length);
});

test('toAnsiHalfBlocks packs two pixel rows into one line of upper half blocks', () => {
  const img = solid(1, 2, 0, 0, 0);
  setPixel(img, 0, 0, 1, 2, 3);
  setPixel(img, 0, 1, 4, 5, 6);
  assert.deepEqual(toAnsiHalfBlocks(img), ['\x1b[38;2;1;2;3;48;2;4;5;6m▀\x1b[0m']);
});

test('toAnsiHalfBlocks does not repeat the colour code for identical neighbours', () => {
  const [line] = toAnsiHalfBlocks(solid(3, 2, 9, 9, 9));
  assert.equal(line, '\x1b[38;2;9;9;9;48;2;9;9;9m▀▀▀\x1b[0m');
});

test('whitePoint finds the brightness that only the top 2% of pixels exceed', () => {
  const img = solid(10, 10, 50, 50, 50);
  for (let x = 0; x < 5; x++) setPixel(img, x, 0, 200, 200, 200);
  assert.equal(whitePoint(img), 200);
  setPixel(img, 4, 0, 50, 50, 50);
  setPixel(img, 3, 0, 50, 50, 50);
  setPixel(img, 2, 0, 50, 50, 50);
  setPixel(img, 1, 0, 50, 50, 50);
  assert.equal(whitePoint(img), 50);
});

test('whitePoint has a floor so a black screen is not amplified', () => {
  assert.equal(whitePoint(solid(4, 4, 3, 3, 3)), 40);
});

test('toBraille treats the given white point as fully lit', () => {
  assert.equal(toBraille(solid(2, 4, 100, 100, 100), 100).lines[0], '⣿');
  const dim = toBraille(solid(2, 4, 100, 100, 100)).lines[0].charCodeAt(0) - 0x2800;
  assert.ok(dim !== 0xff && dim !== 0);
});

const blockIndex = (r: number, g: number, b: number) =>
  BLOCK_PALETTE.findIndex((c) => c[0] === r && c[1] === g && c[2] === b);

test('toBlocks draws a flat cell as a full block in that colour', () => {
  const { lines, fg, bg } = toBlocks(solid(2, 2, 255, 0, 0));
  assert.equal(lines[0], '█');
  assert.equal(fg[0], blockIndex(255, 0, 0));
  assert.equal(bg[0], fg[0]);
});

test('toBlocks splits a two-tone cell into foreground and background', () => {
  const img = solid(2, 2, 0, 0, 255);
  setPixel(img, 0, 0, 255, 255, 255);
  setPixel(img, 0, 1, 255, 255, 255);
  const { lines, fg, bg } = toBlocks(img);
  assert.equal(lines[0], '▌'); // left half
  assert.equal(fg[0], blockIndex(255, 255, 255));
  assert.equal(bg[0], blockIndex(0, 0, 255));
});

test('toBlocks maps each bright quadrant to the right character', () => {
  const cases: Array<[number, number, string]> = [
    [0, 0, '▘'],
    [1, 0, '▝'],
    [0, 1, '▖'],
    [1, 1, '▗'],
  ];
  for (const [x, y, expected] of cases) {
    const img = solid(2, 2, 0, 0, 0);
    setPixel(img, x, y, 255, 255, 255);
    assert.equal(toBlocks(img).lines[0], expected, `quadrant ${x},${y}`);
  }
});

test('toBlocks never emits a space, so indent guides and whitespace markers cannot appear', () => {
  const img = solid(4, 2, 0, 0, 0);
  setPixel(img, 2, 0, 9, 9, 9);
  assert.ok(!toBlocks(img).lines[0].includes(' '));
});

test('toBlocks brightens colours up to the given white point', () => {
  assert.equal(toBlocks(solid(2, 2, 100, 0, 0), 100).fg[0], blockIndex(255, 0, 0));
  assert.notEqual(toBlocks(solid(2, 2, 100, 0, 0)).fg[0], blockIndex(255, 0, 0));
});

test('colourRuns sizes its result to the palette it is given', () => {
  const runs = colourRuns(Uint8Array.from([60, 60]), 1, 2, BLOCK_PALETTE.length);
  assert.equal(runs.length, BLOCK_PALETTE.length);
  assert.deepEqual(runs[60], [{ row: 0, start: 0, end: 2 }]);
});
