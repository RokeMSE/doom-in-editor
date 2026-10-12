import * as vscode from 'vscode';
import { BAR_H, FRAME_W, resample, toAnsiHalfBlocks, type Image } from './frame.ts';

const MAX_BAR_COLUMNS = 160;
// The status bar is 320 x 32 source pixels shown 1.2x taller, as in fitGrid.
const BAR_ASPECT = FRAME_W / (BAR_H * 1.2);

/** A terminal tab owned by the extension that shows DOOM's status bar in 24-bit colour. */
export class HudTerminal {
  private readonly output = new vscode.EventEmitter<string>();
  private readonly input = new vscode.EventEmitter<string>();
  private readonly terminal: vscode.Terminal;
  private columns = 80;
  private last = '';

  /** Keys typed while the terminal has focus. */
  readonly onInput = this.input.event;

  constructor() {
    const resize = (dimensions: vscode.TerminalDimensions | undefined) => {
      if (dimensions) this.columns = dimensions.columns;
      this.last = '';
    };
    this.terminal = vscode.window.createTerminal({
      name: 'DOOM',
      pty: {
        onDidWrite: this.output.event,
        open: resize,
        setDimensions: resize,
        handleInput: (data: string) => this.input.fire(data),
        close: () => undefined,
      },
    });
    this.terminal.show(true);
  }

  /** Redraws the bar in place, with any text lines under it. Does nothing when neither has changed. */
  draw(bar: Image, text: string[]): void {
    const width = Math.max(2, Math.min(this.columns, MAX_BAR_COLUMNS));
    let height = Math.round(width / BAR_ASPECT);
    height = Math.max(2, height - (height % 2));
    const lines = toAnsiHalfBlocks(resample(bar, width, height)).concat(text);
    // Hide the cursor, go to the top-left, draw, then clear whatever was below.
    const frame = '\x1b[?25l\x1b[H' + lines.map((line) => line + '\x1b[K').join('\r\n') + '\x1b[J';
    if (frame === this.last) return;
    this.last = frame;
    this.output.fire(frame);
  }

  dispose(): void {
    this.terminal.dispose();
    this.output.dispose();
    this.input.dispose();
  }
}
