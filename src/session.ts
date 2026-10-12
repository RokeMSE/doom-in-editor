import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { EditorRenderer } from './editorRenderer.ts';
import { DoomEngine, GameExited, enginePaths } from './engine.ts';
import { keyForTerminalInput, menuLines } from './menu.ts';
import {
  BLOCK_PALETTE,
  FRAME_W,
  PALETTE,
  VIEW_H,
  colourRuns,
  fitGrid,
  resample,
  splitFrame,
  toBlocks,
  toBraille,
  whitePoint,
  type Run,
} from './frame.ts';
import { TestPatternSource, type FrameSource } from './frameSource.ts';
import { HudTerminal } from './hudTerminal.ts';
import { Input } from './input.ts';

// DOOM's own tick rate.
const FRAME_MS = 1000 / 35;
const BLANK = '⠀';

let output: vscode.OutputChannel | undefined;

/** The real engine when it has been built, otherwise a test pattern. */
async function createSource(context: vscode.ExtensionContext, config: vscode.WorkspaceConfiguration): Promise<FrameSource> {
  if (process.env.DOOM_IN_EDITOR_SOURCE === 'pattern') return new TestPatternSource();
  const { script, wad } = enginePaths(context.extensionPath);
  if (!fs.existsSync(script)) {
    void vscode.window.showWarningMessage('DOOM in Editor: the engine has not been built (node engine/build.mjs). Showing a test pattern.');
    return new TestPatternSource();
  }
  const wadPath = config.get<string>('wadPath') || wad;
  if (!fs.existsSync(wadPath)) throw new Error(`game data not found at ${wadPath}`);
  output ??= vscode.window.createOutputChannel('DOOM in Editor');
  const channel = output;
  return DoomEngine.load(script, wadPath, (line) => channel.appendLine(line));
}

/** How the game view is drawn: solid quadrant blocks with two colours per cell, or tinted braille dots. */
type Style = 'blocks' | 'braille';

/** One running game: the frame source, the block in the editor and the terminal status bar. */
export class Session {
  frames = 0;
  /** The most recent raw frame, for the self-test. */
  lastFrame: Uint8Array | undefined;
  private white = 100;
  private running = true;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private readonly grid: { rows: number; cols: number };
  private readonly input: Input;

  static async start(context: vscode.ExtensionContext, editor: vscode.TextEditor): Promise<Session> {
    const config = vscode.workspace.getConfiguration('doomInEditor');
    // Load the engine first: if that fails, the file has not been touched yet.
    const source = await createSource(context, config);
    const style: Style = config.get('style') === 'blocks' ? 'blocks' : 'braille';
    const palettes = style === 'braille' ? { foreground: PALETTE } : { foreground: BLOCK_PALETTE, background: BLOCK_PALETTE };
    // Settings can hold anything; a zero or negative size must never reach the code that edits the file.
    const clamp = (value: unknown, fallback: number, min: number, max: number) =>
      Math.min(max, Math.max(min, Math.floor(Number.isFinite(Number(value)) ? Number(value) : fallback)));
    let renderer: EditorRenderer | undefined;
    let hud: HudTerminal | undefined;
    try {
      renderer = await EditorRenderer.start(context, editor, clamp(config.get('rows'), 40, 4, 200), palettes);
      hud = new HudTerminal();
      const session = new Session(renderer, source, hud, clamp(config.get('columns'), 127, 16, 400), style);
      renderer.onLost = (reason) => {
        void vscode.window.showWarningMessage(`DOOM in Editor stopped: ${reason}.`);
        void stop();
      };
      void session.step();
      return session;
    } catch (error) {
      // Leave nothing half-started behind: in particular the renderer's save guard.
      hud?.dispose();
      source.dispose();
      await renderer?.restore();
      throw error;
    }
  }

  private constructor(
    readonly renderer: EditorRenderer,
    readonly source: FrameSource,
    private readonly hud: HudTerminal,
    maxCols: number,
    private readonly style: Style,
  ) {
    this.grid = fitGrid(renderer.rows, maxCols, FRAME_W, VIEW_H);
    this.input = new Input((key, pressed) => source.setKey(key, pressed));
    // Keys also work while the terminal has focus, which is handy for the menu printed there.
    hud.onInput((data) => {
      const key = keyForTerminalInput(data);
      if (key !== undefined) this.input.press(key);
    });
  }

  private async step(): Promise<void> {
    if (!this.running) return;
    const started = Date.now();
    try {
      this.lastFrame = this.source.tick();
      const { view, bar } = splitFrame(this.lastFrame);
      const { rows, cols } = this.grid;
      // Braille packs 2x4 dots into a character, quadrant blocks 2x2.
      const small = resample(view, cols * 2, rows * (this.style === 'braille' ? 4 : 2));
      // Follow the scene's brightness gradually so the picture does not pump from frame to frame.
      this.white += (whitePoint(small) - this.white) * 0.1;
      let lines: string[];
      let runs: Run[][][];
      if (this.style === 'braille') {
        const braille = toBraille(small, this.white);
        lines = braille.lines;
        runs = [colourRuns(braille.colours, rows, cols)];
      } else {
        const blocks = toBlocks(small, this.white);
        lines = blocks.lines;
        runs = [colourRuns(blocks.fg, rows, cols, BLOCK_PALETTE.length), colourRuns(blocks.bg, rows, cols, BLOCK_PALETTE.length)];
      }
      // A width-limited picture is shorter than the block; fill the rest so the line count never changes.
      while (lines.length < this.renderer.rows) lines.push(BLANK.repeat(cols));
      if (await this.renderer.draw(lines, runs)) this.frames++;
      const menu = this.source.menu?.();
      this.hud.draw(bar, menu ? menuLines(menu) : []);
    } catch (error) {
      // Choosing Quit Game in DOOM's menu is a normal way to end.
      if (!(error instanceof GameExited)) void vscode.window.showErrorMessage(`DOOM in Editor stopped: ${error instanceof Error ? error.message : String(error)}`);
      void stop();
      return;
    }
    if (this.running) this.timer = setTimeout(() => void this.step(), Math.max(0, FRAME_MS - (Date.now() - started)));
  }

  private halt(): void {
    this.running = false;
    clearTimeout(this.timer);
    this.input.dispose();
    this.source.dispose();
    this.hud.dispose();
  }

  async stop(): Promise<void> {
    this.halt();
    await this.renderer.restore();
  }

  /** Ends the game without restoring the file. Only for testing crash recovery. */
  async abandon(): Promise<void> {
    this.halt();
    await this.renderer.abandon();
  }
}

let current: Session | undefined;

export function currentSession(): Session | undefined {
  return current;
}

// Starting takes a moment and stopping edits the file, so play and stop must never overlap.
// Every request waits for the one before it.
let lifecycle: Promise<void> = Promise.resolve();

function serialised(action: () => Promise<void>): Promise<void> {
  const run = lifecycle.then(action);
  lifecycle = run.catch(() => undefined);
  return run;
}

export function play(context: vscode.ExtensionContext): Promise<void> {
  return serialised(async () => {
    if (current) return;
    const editor = vscode.window.activeTextEditor;
    if (!editor) {
      void vscode.window.showWarningMessage('DOOM in Editor: open a text file first.');
      return;
    }
    let session: Session;
    try {
      session = await Session.start(context, editor);
    } catch (error) {
      void vscode.window.showErrorMessage(`DOOM in Editor could not start: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    // The user may have switched tabs while the engine loaded; do not play in a hidden file.
    if (vscode.window.activeTextEditor?.document !== editor.document) {
      await session.stop();
      return;
    }
    current = session;
    await vscode.commands.executeCommand('setContext', 'doomInEditor.active', true);
  });
}

function end(finish: (session: Session) => Promise<void>): Promise<void> {
  return serialised(async () => {
    const session = current;
    if (!session) return;
    current = undefined;
    try {
      await vscode.commands.executeCommand('setContext', 'doomInEditor.active', false);
    } finally {
      await finish(session);
    }
  });
}

export function stop(): Promise<void> {
  return end((session) => session.stop());
}

export function abandonForTest(): Promise<void> {
  return end((session) => session.abandon());
}
