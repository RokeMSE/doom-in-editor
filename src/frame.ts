// Pure conversion from DOOM's frame buffer to editor text and terminal output.
// No VS Code imports here so it can be unit tested with plain Node.

export const FRAME_W = 320;
export const FRAME_H = 200;
export const BAR_H = 32;
export const VIEW_H = FRAME_H - BAR_H;

// DOOM's 320x200 picture was meant for a 4:3 screen, so its pixels are 1.2x taller than wide.
const PIXEL_ASPECT = 1.2;

export interface Image {
  width: number;
  height: number;
  /** 3 bytes per pixel, row by row. */
  rgb: Uint8Array;
}

export interface Run {
  row: number;
  start: number;
  end: number;
}

// Brightness is carried by how many dots are lit, so the palette only needs hues.
export const PALETTE: ReadonlyArray<readonly [number, number, number]> = [
  [255, 255, 255], // white
  [255, 225, 190], // pale tan
  [255, 180, 180], // pink
  [255, 64, 64], // red
  [255, 120, 50], // orange-red
  [255, 165, 80], // brown
  [255, 205, 150], // tan
  [255, 235, 90], // yellow
  [190, 255, 90], // lime
  [90, 255, 90], // green
  [90, 255, 200], // teal
  [120, 235, 255], // cyan
  [150, 190, 255], // light blue
  [90, 110, 255], // blue
  [190, 120, 255], // purple
  [255, 110, 220], // magenta
];

/** Splits a 320x200 frame (4 bytes per pixel: B, G, R, unused) into the 3D view and the status bar. */
export function splitFrame(frame: Uint8Array): { view: Image; bar: Image } {
  const toImage = (firstRow: number, height: number): Image => {
    const rgb = new Uint8Array(FRAME_W * height * 3);
    let src = firstRow * FRAME_W * 4;
    for (let dst = 0; dst < rgb.length; dst += 3, src += 4) {
      rgb[dst] = frame[src + 2];
      rgb[dst + 1] = frame[src + 1];
      rgb[dst + 2] = frame[src];
    }
    return { width: FRAME_W, height, rgb };
  };
  return { view: toImage(0, VIEW_H), bar: toImage(VIEW_H, BAR_H) };
}

/**
 * Largest braille grid that fits in maxRows x maxCols while keeping the picture's shape.
 * A braille cell is 2 dots wide and 4 tall, and an editor cell is about twice as tall as wide,
 * so dots come out roughly square.
 */
export function fitGrid(maxRows: number, maxCols: number, srcW: number, srcH: number): { rows: number; cols: number } {
  const aspect = srcW / (srcH * PIXEL_ASPECT);
  let rows = maxRows;
  let cols = Math.round((rows * 4 * aspect) / 2);
  if (cols > maxCols) {
    cols = maxCols;
    rows = Math.min(maxRows, Math.round((cols * 2) / aspect / 4));
  }
  return { rows: Math.max(1, rows), cols: Math.max(1, cols) };
}

/** Scales an image by averaging the source pixels that fall inside each target pixel. */
export function resample(img: Image, width: number, height: number): Image {
  const rgb = new Uint8Array(width * height * 3);
  for (let ty = 0; ty < height; ty++) {
    const y0 = Math.floor((ty * img.height) / height);
    const y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * img.height) / height));
    for (let tx = 0; tx < width; tx++) {
      const x0 = Math.floor((tx * img.width) / width);
      const x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * img.width) / width));
      let r = 0;
      let g = 0;
      let b = 0;
      for (let y = y0; y < y1; y++) {
        let i = (y * img.width + x0) * 3;
        for (let x = x0; x < x1; x++, i += 3) {
          r += img.rgb[i];
          g += img.rgb[i + 1];
          b += img.rgb[i + 2];
        }
      }
      const n = (y1 - y0) * (x1 - x0);
      const o = (ty * width + tx) * 3;
      rgb[o] = Math.round(r / n);
      rgb[o + 1] = Math.round(g / n);
      rgb[o + 2] = Math.round(b / n);
    }
  }
  return { width, height, rgb };
}

// Braille bit for the dot at [y][x] within a cell.
const DOT_BITS = [
  [0x01, 0x08],
  [0x02, 0x10],
  [0x04, 0x20],
  [0x40, 0x80],
];

// Ordered-dither thresholds for the same positions, so brightness becomes dot density.
const DITHER = [
  [0, 4],
  [6, 2],
  [3, 7],
  [5, 1],
].map((row) => row.map((v) => (v + 0.5) / 8));

const GAMMA = 0.8;
// Never stretch a nearly black screen into noise.
const MIN_WHITE_POINT = 40;

function luminance(r: number, g: number, b: number): number {
  return Math.round(0.299 * r + 0.587 * g + 0.114 * b);
}

/**
 * The luminance (0-255) that should become "all dots lit" for this image: its 98th percentile.
 * DOOM is dark, with most of a typical frame below 50, so without this nearly every cell would
 * show one or two dots and the scene would be unreadable.
 */
export function whitePoint(img: Image): number {
  const histogram = new Uint32Array(256);
  const pixels = img.width * img.height;
  for (let i = 0; i < pixels * 3; i += 3) histogram[luminance(img.rgb[i], img.rgb[i + 1], img.rgb[i + 2])]++;
  let remaining = pixels * 0.02;
  for (let level = 255; level > MIN_WHITE_POINT; level--) {
    remaining -= histogram[level];
    if (remaining < 0) return level;
  }
  return MIN_WHITE_POINT;
}

function nearestPaletteIndex(r: number, g: number, b: number): number {
  let best = 0;
  let bestDist = Infinity;
  for (let i = 0; i < PALETTE.length; i++) {
    const [pr, pg, pb] = PALETTE[i];
    const dist = (r - pr) ** 2 + (g - pg) ** 2 + (b - pb) ** 2;
    if (dist < bestDist) {
      bestDist = dist;
      best = i;
    }
  }
  return best;
}

/**
 * Converts an image whose size is (cols * 2) x (rows * 4) into braille text, one string per row,
 * plus one palette index per cell. `white` is the luminance shown as fully lit (see whitePoint).
 */
export function toBraille(img: Image, white = 255): { lines: string[]; colours: Uint8Array; rows: number; cols: number } {
  const brightness = new Float32Array(256);
  for (let v = 0; v < 256; v++) brightness[v] = Math.pow(Math.min(1, v / white), GAMMA);
  const cols = img.width >> 1;
  const rows = img.height >> 2;
  const lines: string[] = [];
  const colours = new Uint8Array(rows * cols);
  for (let row = 0; row < rows; row++) {
    let line = '';
    let previous = 0;
    for (let col = 0; col < cols; col++) {
      let bits = 0;
      let r = 0;
      let g = 0;
      let b = 0;
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const i = ((row * 4 + dy) * img.width + col * 2 + dx) * 3;
          const pr = img.rgb[i];
          const pg = img.rgb[i + 1];
          const pb = img.rgb[i + 2];
          r += pr;
          g += pg;
          b += pb;
          if (brightness[luminance(pr, pg, pb)] > DITHER[dy][dx]) bits |= DOT_BITS[dy][dx];
        }
      }
      const max = Math.max(r, g, b);
      if (bits !== 0 && max > 0) {
        const scale = 255 / max;
        previous = nearestPaletteIndex(r * scale, g * scale, b * scale);
      }
      colours[row * cols + col] = previous;
      line += String.fromCharCode(0x2800 + bits);
    }
    lines.push(line);
  }
  return { lines, colours, rows, cols };
}

/** Groups same-coloured neighbours on each row. Result is indexed by palette colour. */
export function colourRuns(colours: Uint8Array, rows: number, cols: number, paletteSize = PALETTE.length): Run[][] {
  const runs: Run[][] = Array.from({ length: paletteSize }, () => []);
  for (let row = 0; row < rows; row++) {
    let start = 0;
    for (let col = 1; col <= cols; col++) {
      const colour = colours[row * cols + start];
      if (col === cols || colours[row * cols + col] !== colour) {
        runs[colour].push({ row, start, end: col });
        start = col;
      }
    }
  }
  return runs;
}

/**
 * Converts an image with an even height into terminal lines of upper half blocks:
 * the top pixel is the foreground colour and the bottom pixel the background.
 */
export function toAnsiHalfBlocks(img: Image): string[] {
  const lines: string[] = [];
  for (let y = 0; y + 1 < img.height; y += 2) {
    let line = '';
    let last = '';
    for (let x = 0; x < img.width; x++) {
      const t = (y * img.width + x) * 3;
      const u = t + img.width * 3;
      const sgr = `38;2;${img.rgb[t]};${img.rgb[t + 1]};${img.rgb[t + 2]};48;2;${img.rgb[u]};${img.rgb[u + 1]};${img.rgb[u + 2]}`;
      if (sgr !== last) {
        line += `\x1b[${sgr}m`;
        last = sgr;
      }
      line += '▀';
    }
    lines.push(line + '\x1b[0m');
  }
  return lines;
}

// Block style: each cell is a 2x2 quadrant character with its own foreground and background colour.
const BLOCK_LEVELS = [0, 85, 170, 255];

/** Every combination of four levels per channel: 64 colours, index = red * 16 + green * 4 + blue. */
export const BLOCK_PALETTE: ReadonlyArray<readonly [number, number, number]> = BLOCK_LEVELS.flatMap((r) =>
  BLOCK_LEVELS.flatMap((g) => BLOCK_LEVELS.map((b) => [r, g, b] as const)),
);

// Indexed by which quadrants are foreground: 1 = top-left, 2 = top-right, 4 = bottom-left, 8 = bottom-right.
// Index 0 is unused: a cell with no foreground is drawn as a full block instead of a space.
const QUADRANTS = '█▘▝▀▖▌▞▛▗▚▐▜▄▙▟█';
const FULL_BLOCK = '█';

function blockPaletteIndex(r: number, g: number, b: number): number {
  return Math.round(r / 85) * 16 + Math.round(g / 85) * 4 + Math.round(b / 85);
}

/**
 * Converts an image whose size is (cols * 2) x (rows * 2) into quadrant block characters, one
 * string per row, plus a foreground and a background BLOCK_PALETTE index per cell. Each cell's four
 * pixels are split into a brighter and a darker group, which become the two colours.
 * `white` is the luminance shown at full brightness (see whitePoint).
 */
export function toBlocks(
  img: Image,
  white = 255,
): { lines: string[]; fg: Uint8Array; bg: Uint8Array; rows: number; cols: number } {
  const level = new Float32Array(256);
  for (let v = 0; v < 256; v++) level[v] = 255 * Math.pow(Math.min(1, v / white), GAMMA);
  const cols = img.width >> 1;
  const rows = img.height >> 1;
  const lines: string[] = [];
  const fg = new Uint8Array(rows * cols);
  const bg = new Uint8Array(rows * cols);
  const r = new Float32Array(4);
  const g = new Float32Array(4);
  const b = new Float32Array(4);
  const lum = new Float32Array(4);
  for (let row = 0; row < rows; row++) {
    let line = '';
    for (let col = 0; col < cols; col++) {
      let mean = 0;
      for (let q = 0; q < 4; q++) {
        const i = ((row * 2 + (q >> 1)) * img.width + col * 2 + (q & 1)) * 3;
        r[q] = level[img.rgb[i]];
        g[q] = level[img.rgb[i + 1]];
        b[q] = level[img.rgb[i + 2]];
        lum[q] = 0.299 * r[q] + 0.587 * g[q] + 0.114 * b[q];
        mean += lum[q] / 4;
      }
      let bits = 0;
      let count = 0;
      const sum = [0, 0, 0, 0, 0, 0]; // bright r, g, b then dark r, g, b
      for (let q = 0; q < 4; q++) {
        const bright = lum[q] > mean;
        if (bright) {
          bits |= 1 << q;
          count++;
        }
        const o = bright ? 0 : 3;
        sum[o] += r[q];
        sum[o + 1] += g[q];
        sum[o + 2] += b[q];
      }
      const dark = blockPaletteIndex(sum[3] / (4 - count), sum[4] / (4 - count), sum[5] / (4 - count));
      const bright = count === 0 ? dark : blockPaletteIndex(sum[0] / count, sum[1] / count, sum[2] / count);
      const cell = row * cols + col;
      if (bright === dark) {
        fg[cell] = bg[cell] = dark;
        line += FULL_BLOCK;
      } else {
        fg[cell] = bright;
        bg[cell] = dark;
        line += QUADRANTS[bits];
      }
    }
    lines.push(line);
  }
  return { lines, fg, bg, rows, cols };
}
