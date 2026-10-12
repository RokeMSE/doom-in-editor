import { FRAME_H, FRAME_W, VIEW_H } from './frame.ts';

/** Anything that can produce DOOM-shaped frames: the real engine, or a stand-in. */
export interface FrameSource {
  /** Advances one step and returns a 320x200 frame, 4 bytes per pixel (B, G, R, unused). */
  tick(): Uint8Array;
  setKey(key: number, pressed: boolean): void;
  /** The open menu or prompt as described by dg_menu, or undefined when none is open. */
  menu?(): string | undefined;
  dispose(): void;
}

/** A moving colour pattern with a fake status bar, used until the engine is built and for self-tests. */
export class TestPatternSource implements FrameSource {
  private readonly frame = new Uint8Array(FRAME_W * FRAME_H * 4);
  private t = 0;

  tick(): Uint8Array {
    const t = this.t++;
    for (let y = 0; y < FRAME_H; y++) {
      for (let x = 0; x < FRAME_W; x++) {
        const i = (y * FRAME_W + x) * 4;
        if (y < VIEW_H) {
          const wave = Math.sin((x + t * 3) * 0.05) + Math.cos((y - t * 2) * 0.07);
          const level = Math.floor((wave + 2) * 63.75);
          this.frame[i] = (x + t) & 0xff;
          this.frame[i + 1] = level;
          this.frame[i + 2] = 255 - level;
        } else {
          const box = Math.floor(x / 40) % 2 === 0;
          this.frame[i] = box ? 90 : 60;
          this.frame[i + 1] = box ? 90 : 60;
          this.frame[i + 2] = box ? 90 : 200;
        }
      }
    }
    return this.frame;
  }

  /** Every key event received, for the self-test. */
  readonly keys: Array<[number, boolean]> = [];

  setKey(key: number, pressed: boolean): void {
    this.keys.push([key, pressed]);
  }

  dispose(): void {}
}
