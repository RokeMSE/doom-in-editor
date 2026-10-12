import * as fs from 'node:fs';
import * as path from 'node:path';
import { FRAME_H, FRAME_W } from './frame.ts';
import type { FrameSource } from './frameSource.ts';

interface DoomModule {
  HEAPU8: Uint8Array;
  FS: { writeFile(path: string, data: Uint8Array): void };
  stringToNewUTF8(text: string): number;
  UTF8ToString(pointer: number): string;
  _dg_menu(): number;
  _dg_start(iwadPath: number): void;
  _dg_tick(): void;
  _dg_push_key(pressed: number, key: number): void;
  _dg_screen(): number;
}

type CreateDoom = (options: { print(line: string): void; printErr(line: string): void }) => Promise<DoomModule>;

/** Where the compiled engine lives inside the extension (produced by engine/build.mjs). */
export function enginePaths(extensionPath: string): { script: string; wad: string } {
  const out = path.join(extensionPath, 'engine', 'out');
  return { script: path.join(out, 'doom.js'), wad: path.join(out, 'freedoom1.wad') };
}

/** Thrown by tick() when the player quits from DOOM's own menu. */
export class GameExited extends Error {}

/** The real DOOM engine, compiled to WebAssembly and running inside the extension host. */
export class DoomEngine implements FrameSource {
  static async load(script: string, wadPath: string, log: (line: string) => void): Promise<DoomEngine> {
    const createDoom = require(script) as CreateDoom;
    const module = await createDoom({ print: log, printErr: log });
    const iwad = '/' + path.basename(wadPath);
    module.FS.writeFile(iwad, fs.readFileSync(wadPath));
    try {
      module._dg_start(module.stringToNewUTF8(iwad));
    } catch (error) {
      throw new Error(`the engine failed to start (${describe(error)}); see the "DOOM in Editor" output for details`);
    }
    return new DoomEngine(module, module._dg_screen());
  }

  private constructor(
    private module: DoomModule | undefined,
    private readonly screen: number,
  ) {}

  tick(): Uint8Array {
    const module = this.module;
    if (!module) throw new Error('the engine is no longer running');
    try {
      module._dg_tick();
    } catch (error) {
      this.module = undefined;
      // Quitting from the menu calls exit(0), which Emscripten raises as an ExitStatus.
      // Anything else is the engine crashing and should be reported as such.
      const exit = error as { name?: string; status?: number };
      if (exit?.name === 'ExitStatus' && exit.status === 0) throw new GameExited('the game exited');
      throw new Error(`the engine crashed (${describe(error)})`);
    }
    // Look the heap up every time: it is replaced whenever the engine's memory grows.
    return module.HEAPU8.subarray(this.screen, this.screen + FRAME_W * FRAME_H * 4);
  }

  menu(): string | undefined {
    const text = this.module?._dg_menu();
    return text ? this.module!.UTF8ToString(text) : undefined;
  }

  setKey(key: number, pressed: boolean): void {
    this.module?._dg_push_key(pressed ? 1 : 0, key);
  }

  dispose(): void {
    this.module = undefined;
  }
}

function describe(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
