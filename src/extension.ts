import * as vscode from 'vscode';
import { recoverInterrupted } from './editorRenderer.ts';
import { runSelfTest } from './selftest.ts';
import { pressNamedKey } from './input.ts';
import { currentSession, play, stop } from './session.ts';

const BUTTON_COMMANDS = {
  turnLeft: 'left',
  forward: 'up',
  back: 'down',
  turnRight: 'right',
  fire: 'fire',
  use: 'use',
  menu: 'escape',
};

export async function activate(context: vscode.ExtensionContext): Promise<void> {
  await recoverInterrupted(context);

  context.subscriptions.push(
    vscode.commands.registerCommand('doomInEditor.play', () => play(context)),
    vscode.commands.registerCommand('doomInEditor.stop', () => stop()),
    vscode.commands.registerCommand('doomInEditor.key', (name: unknown) => pressNamedKey(name)),
    // Bound to editing shortcuts while the game runs so they cannot change the file.
    vscode.commands.registerCommand('doomInEditor.noop', () => undefined),
    // One command per on-screen button, because menu entries cannot carry arguments.
    ...Object.entries(BUTTON_COMMANDS).map(([command, key]) =>
      vscode.commands.registerCommand(`doomInEditor.${command}`, () => pressNamedKey(key)),
    ),
    // The game belongs to one editor. Leaving it or closing its file ends the game and returns the code.
    vscode.window.onDidChangeActiveTextEditor((editor) => {
      const session = currentSession();
      if (session && editor?.document !== session.renderer.document) void stop();
    }),
    vscode.workspace.onDidCloseTextDocument((document) => {
      if (currentSession()?.renderer.document === document) void stop();
    }),
  );

  if (process.env.DOOM_IN_EDITOR_SELFTEST) void runSelfTest(context);
}

export function deactivate(): Promise<void> {
  return stop();
}
