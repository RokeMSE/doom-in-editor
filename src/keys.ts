// Key handling that does not depend on VS Code, so it can be unit tested.

/** Key codes as the DOOM engine expects them (doomkeys.h). */
export const KEY = {
  right: 0xae,
  left: 0xac,
  up: 0xad,
  down: 0xaf,
  strafeLeft: 0xa0,
  strafeRight: 0xa1,
  use: 0xa2,
  fire: 0xa3,
  enter: 13,
  escape: 27,
} as const;

export type KeyName = keyof typeof KEY;

const TEXT_KEYS: Record<string, number> = {
  w: KEY.up,
  s: KEY.down,
  a: KEY.strafeLeft,
  d: KEY.strafeRight,
  e: KEY.use,
  f: KEY.fire,
  // Esc itself leaves the game and restores the file, so M opens and closes DOOM's menu.
  m: KEY.escape,
  ' ': KEY.fire,
  '\n': KEY.enter,
  '\r\n': KEY.enter,
};

/** Maps a typed character to a game key. Digits (weapons) and y/n (prompts) pass through as themselves. */
export function keyForText(text: string): number | undefined {
  const lower = text.toLowerCase();
  if (lower in TEXT_KEYS) return TEXT_KEYS[lower];
  if (/^[0-9yn]$/.test(lower)) return lower.charCodeAt(0);
  return undefined;
}

/**
 * The editor only reports "a key was typed", never "a key was released". This turns those events
 * into press/release pairs: a lone event is a short tap, and a stream of auto-repeat events is a hold
 * that ends shortly after the stream stops.
 */
export class KeyPulser {
  private readonly held = new Map<number, ReturnType<typeof setTimeout>>();
  private readonly setKey: (key: number, pressed: boolean) => void;
  private readonly tapMs: number;
  private readonly repeatMs: number;

  constructor(setKey: (key: number, pressed: boolean) => void, tapMs: number, repeatMs: number) {
    this.setKey = setKey;
    this.tapMs = tapMs;
    this.repeatMs = repeatMs;
  }

  press(key: number): void {
    const existing = this.held.get(key);
    if (existing === undefined) this.setKey(key, true);
    else clearTimeout(existing);
    this.held.set(
      key,
      setTimeout(
        () => {
          this.held.delete(key);
          this.setKey(key, false);
        },
        existing === undefined ? this.tapMs : this.repeatMs,
      ),
    );
  }

  releaseAll(): void {
    for (const [key, timer] of this.held) {
      clearTimeout(timer);
      this.setKey(key, false);
    }
    this.held.clear();
  }
}
