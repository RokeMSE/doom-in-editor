// End-to-end check that the user's file survives a game. Runs only when the environment variable
// DOOM_IN_EDITOR_SELFTEST names a file to play in; results go to DOOM_IN_EDITOR_SELFTEST_OUT.
import * as fs from 'node:fs';
import * as vscode from 'vscode';
import { recoverInterrupted } from './editorRenderer.ts';
import type { TestPatternSource } from './frameSource.ts';
import { abandonForTest, currentSession } from './session.ts';
import { looksLikeFrame } from './snapshot.ts';

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function blockLines(document: vscode.TextDocument): string[] {
  const renderer = currentSession()!.renderer;
  const lines: string[] = [];
  for (let i = 0; i < renderer.rows; i++) lines.push(document.lineAt(renderer.startLine + i).text);
  return lines;
}

/** Plays the real engine in the editor: starts a level through the menu, moves, fires, saves and stops. */
async function engineScenario(target: string, result: Record<string, unknown>): Promise<void> {
  const original = fs.readFileSync(target);
  const sameOnDisk = () => fs.readFileSync(target).equals(original);
  const document = await vscode.workspace.openTextDocument(target);
  await vscode.window.showTextDocument(document);
  await sleep(2000);
  const originalText = document.getText();
  const type = (text: string) => vscode.commands.executeCommand('type', { text });

  const startedAt = Date.now();
  await vscode.commands.executeCommand('doomInEditor.play');
  result.startMs = Date.now() - startedAt;
  const session = currentSession();
  if (!session) throw new Error('the game did not start');
  result.usingRealEngine = !('keys' in session.source);
  await sleep(1500);
  // Menu, New Game, episode, skill.
  const menus: Array<string | undefined> = [];
  for (let i = 0; i < 4; i++) {
    await type('\n');
    await sleep(450);
    menus.push(session.source.menu?.()?.replace(/\n/g, ' '));
  }
  result.menuAfterEachEnter = menus;
  await sleep(2000);
  result.menuClosedInLevel = session.source.menu?.() === undefined;
  const before = Buffer.from(session.lastFrame!);
  for (let i = 0; i < 15; i++) {
    await type('w');
    await sleep(100);
  }
  await type(' ');
  await sleep(300);
  result.pictureChangedAfterWalking = !before.equals(Buffer.from(session.lastFrame!));

  const seen = new Set<string>();
  const framesBefore = session.frames;
  for (let i = 0; i < 10; i++) {
    seen.add(blockLines(document).join('\n'));
    await type('d');
    await sleep(300);
  }
  result.fps = +((session.frames - framesBefore) / 3).toFixed(1);
  result.distinctBlocksOutOf10 = seen.size;
  result.bufferShowsFrame = looksLikeFrame(blockLines(document));
  if (process.env.DOOM_IN_EDITOR_SELFTEST_DUMP) fs.writeFileSync(process.env.DOOM_IN_EDITOR_SELFTEST_DUMP, blockLines(document).join('\n'));

  let savesIdentical = 0;
  for (let i = 0; i < 5; i++) {
    if ((await document.save()) && sameOnDisk()) savesIdentical++;
    await sleep(137);
  }
  result.manualSavesIdenticalOutOf5 = savesIdentical;

  await vscode.commands.executeCommand('doomInEditor.stop');
  await sleep(500);
  result.textRestoredOnStop = document.getText() === originalText;
  result.dirtyAfterStop = document.isDirty;
  result.diskIdenticalAtEnd = sameOnDisk();
}

export async function runSelfTest(context: vscode.ExtensionContext): Promise<void> {
  const target = process.env.DOOM_IN_EDITOR_SELFTEST!;
  const out = process.env.DOOM_IN_EDITOR_SELFTEST_OUT!;
  const result: Record<string, unknown> = {};
  if (process.env.DOOM_IN_EDITOR_SOURCE !== 'pattern') {
    try {
      await engineScenario(target, result);
    } catch (error) {
      result.error = error instanceof Error ? error.stack : String(error);
    }
    fs.writeFileSync(out, JSON.stringify(result, null, 2));
    await vscode.commands.executeCommand('workbench.action.files.revert');
    await vscode.commands.executeCommand('workbench.action.closeWindow');
    return;
  }
  try {
    const original = fs.readFileSync(target);
    const sameOnDisk = () => fs.readFileSync(target).equals(original);
    const document = await vscode.workspace.openTextDocument(target);
    await vscode.window.showTextDocument(document);
    await sleep(2000);
    const originalText = document.getText();
    result.autoSave = vscode.workspace.getConfiguration('files').get('autoSave');

    await vscode.commands.executeCommand('doomInEditor.play');
    await sleep(3000);
    const session = currentSession()!;
    result.rows = session.renderer.rows;
    result.fps = +(session.frames / 3).toFixed(1);
    result.bufferShowsFrame = looksLikeFrame(blockLines(document));
    result.lineCountUnchanged = document.lineCount === originalText.split(/\r?\n/).length;

    // Typing must reach the game, not the file.
    const keys = (session.source as TestPatternSource).keys;
    await vscode.commands.executeCommand('type', { text: 'w' });
    await vscode.commands.executeCommand('doomInEditor.fire');
    await sleep(500);
    result.keyEvents = keys.map(([key, pressed]) => `${key.toString(16)}${pressed ? '+' : '-'}`).join(' ');
    result.typingDidNotEditFile = looksLikeFrame(blockLines(document)) && !document.getText().includes('w⠀');

    // Manual save in the middle of the game.
    const beforeSave = fs.statSync(target).mtimeMs;
    let savesIdentical = 0;
    for (let i = 0; i < 10; i++) {
      if ((await document.save()) && sameOnDisk()) savesIdentical++;
      await sleep(137);
    }
    result.manualSavesIdenticalOutOf10 = savesIdentical;
    result.manualSaveWroteFile = fs.statSync(target).mtimeMs > beforeSave;
    await sleep(500);
    result.frameRedrawnAfterSave = looksLikeFrame(blockLines(document));

    // Auto-save (if the profile has it on) fires repeatedly while frames keep the buffer dirty.
    const beforeAuto = fs.statSync(target).mtimeMs;
    let identicalThroughout = true;
    for (let i = 0; i < 40; i++) {
      await sleep(100);
      identicalThroughout &&= sameOnDisk();
    }
    result.autoSaveWroteFile = fs.statSync(target).mtimeMs > beforeAuto;
    result.diskIdenticalDuringAutoSave = identicalThroughout;

    await vscode.commands.executeCommand('doomInEditor.stop');
    await sleep(500);
    result.textRestoredOnStop = document.getText() === originalText;
    result.dirtyAfterStop = document.isDirty;
    result.diskIdenticalAfterStop = sameOnDisk();

    const play = () => vscode.commands.executeCommand('doomInEditor.play');
    const stop = () => vscode.commands.executeCommand('doomInEditor.stop');

    // Something else inserts a line above the block mid-game: the game must stop, and the code
    // must come back at its new position without touching the inserted line.
    await play();
    await sleep(1000);
    const eol = document.eol === vscode.EndOfLine.CRLF ? '\r\n' : '\n';
    // VS Code rejects an edit if the document changed while it was in transit, and frames change
    // it constantly, so keep trying until one lands.
    let applied = false;
    for (let attempt = 0; attempt < 200 && !applied; attempt++) {
      const insert = new vscode.WorkspaceEdit();
      insert.insert(document.uri, new vscode.Position(0, 0), '# foreign' + eol);
      applied = await vscode.workspace.applyEdit(insert);
    }
    result.foreignEditApplied = applied;
    if (!applied) throw new Error('the foreign edit never applied');
    await sleep(1500);
    result.foreignEditStoppedGame = currentSession() === undefined;
    result.foreignEditTextCorrect = document.getText() === '# foreign' + eol + originalText;
    if (!result.foreignEditTextCorrect) throw new Error('unexpected text after the foreign edit; stopping before editing further');
    const remove = new vscode.WorkspaceEdit();
    remove.delete(document.uri, new vscode.Range(0, 0, 1, 0));
    await vscode.workspace.applyEdit(remove);
    await document.save();
    result.cleanAfterForeignEdit = document.getText() === originalText && sameOnDisk();

    // Play requested twice at once must give one game that stops cleanly.
    await Promise.all([play(), play()]);
    await sleep(1000);
    await stop();
    await sleep(500);
    result.doublePlayRestored = document.getText() === originalText && currentSession() === undefined;

    // Rapid play/stop requests fired without waiting for each other.
    await Promise.all([play(), stop(), play(), stop(), play(), stop()]);
    await sleep(500);
    result.rapidPlayStopRestored = document.getText() === originalText && currentSession() === undefined;

    // A save that skips save participants bypasses the guard; the frame must not stay on disk.
    await play();
    await sleep(1000);
    await vscode.commands.executeCommand('workbench.action.files.saveWithoutFormatting');
    await sleep(2000);
    result.diskIdenticalAfterUnguardedSave = sameOnDisk();
    const framesBefore = currentSession()?.frames ?? -1;
    await sleep(700);
    result.gameContinuesAfterUnguardedSave = (currentSession()?.frames ?? -1) > framesBefore;
    await stop();
    await sleep(500);
    result.textRestoredAfterUnguardedSave = document.getText() === originalText && sameOnDisk();

    // Simulated crash: the game ends without restoring, then activation-time recovery runs.
    await play();
    await sleep(1500);
    await abandonForTest();
    result.frameLeftBehindByCrash = document.getText() !== originalText;
    result.recoveredFiles = await recoverInterrupted(context, true);
    result.textRestoredByRecovery = document.getText() === originalText;
    // With auto-save on, nothing guards the file between the crash and the recovery, so give
    // auto-save time to write the recovered text before the final comparison.
    result.diskIdenticalRightAfterRecovery = sameOnDisk();
    await sleep(2500);
    result.diskIdenticalAtEnd = sameOnDisk();
  } catch (error) {
    result.error = error instanceof Error ? error.stack : String(error);
  }
  fs.writeFileSync(out, JSON.stringify(result, null, 2));
  await vscode.commands.executeCommand('workbench.action.files.revert');
  await vscode.commands.executeCommand('workbench.action.closeWindow');
}
