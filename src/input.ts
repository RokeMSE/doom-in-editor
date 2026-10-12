import * as vscode from 'vscode';
import { KEY, KeyPulser, keyForText, type KeyName } from './keys.ts';

const BUTTONS: Array<{ key: KeyName; icon: string; tooltip: string }> = [
  { key: 'left', icon: 'arrow-left', tooltip: 'Turn left' },
  { key: 'up', icon: 'arrow-up', tooltip: 'Forward' },
  { key: 'down', icon: 'arrow-down', tooltip: 'Back' },
  { key: 'right', icon: 'arrow-right', tooltip: 'Turn right' },
  { key: 'fire', icon: 'flame', tooltip: 'Fire' },
  { key: 'use', icon: 'key', tooltip: 'Use / open' },
  { key: 'escape', icon: 'menu', tooltip: 'Menu' },
];

let active: KeyPulser | undefined;

/** Sends a named key to the running game, if any. Used by keybindings and the clickable controls. */
export function pressNamedKey(name: unknown): void {
  if (typeof name === 'string' && name in KEY) active?.press(KEY[name as KeyName]);
}

/**
 * Keyboard and clickable controls for one game. While it exists, typing in the editor is captured
 * instead of being inserted into the file.
 */
export class Input {
  private readonly pulser: KeyPulser;
  private readonly disposables: vscode.Disposable[] = [];

  constructor(setKey: (key: number, pressed: boolean) => void) {
    const config = vscode.workspace.getConfiguration('doomInEditor');
    this.pulser = new KeyPulser(setKey, config.get('tapMs', 250), config.get('repeatMs', 120));
    active = this.pulser;

    try {
      this.disposables.push(
        vscode.commands.registerCommand('type', (args: { text?: string }) => {
          const key = keyForText(args?.text ?? '');
          if (key !== undefined) this.pulser.press(key);
        }),
      );
    } catch {
      // Only one extension may take over typing, and another one (a Vim emulator, usually) already has.
      void vscode.window.showWarningMessage(
        'DOOM in Editor: another extension is handling typing, so letter keys are unavailable. Arrow keys and the on-screen buttons still work.',
      );
    }

    BUTTONS.forEach((button, index) => {
      const item = vscode.window.createStatusBarItem(vscode.StatusBarAlignment.Left, 1000 - index);
      item.text = `$(${button.icon})`;
      item.tooltip = `DOOM: ${button.tooltip}`;
      item.command = { command: 'doomInEditor.key', title: button.tooltip, arguments: [button.key] };
      item.show();
      this.disposables.push(item);
    });
  }

  /** Sends a raw game key, for input that arrives from somewhere other than the editor. */
  press(key: number): void {
    this.pulser.press(key);
  }

  dispose(): void {
    this.pulser.releaseAll();
    if (active === this.pulser) active = undefined;
    for (const disposable of this.disposables) disposable.dispose();
  }
}
