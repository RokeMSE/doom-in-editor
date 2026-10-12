import * as vscode from 'vscode';
import type { Run } from './frame.ts';
import { chooseBlock, findBlock, findFrameRun, hasFrameLines, looksLikeFrame, type Snapshot } from './snapshot.ts';

const KEY_PREFIX = 'doomInEditor.snapshot:';
// A running game refreshes its stored snapshot this often, so other windows can tell it is alive.
const HEARTBEAT_MS = 5000;
const OWNER_ALIVE_MS = 20000;
const MAX_AGE_MS = 7 * 24 * 60 * 60 * 1000;
// About three seconds of frames that could not be written (for example a read-only file).
const MAX_FAILED_DRAWS = 90;

interface StoredSnapshot extends Snapshot {
  /** When the owning game last confirmed it was running. */
  alive: number;
}

type Rgb = readonly [number, number, number];

/** The colours a drawing style needs: one for the text of each cell, optionally one behind it. */
export interface Palettes {
  foreground: ReadonlyArray<Rgb>;
  background?: ReadonlyArray<Rgb>;
}

function allLines(document: vscode.TextDocument): string[] {
  const lines: string[] = [];
  for (let i = 0; i < document.lineCount; i++) lines.push(document.lineAt(i).text);
  return lines;
}

/** Replaces `count` whole lines starting at `start`. The caller guarantees they exist. */
function replaceLines(document: vscode.TextDocument, start: number, count: number, lines: string[]): Thenable<boolean> {
  const last = start + count - 1;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(start, 0, last, document.lineAt(last).text.length), lines.join('\n'));
  return vscode.workspace.applyEdit(edit);
}

function replaceAll(document: vscode.TextDocument, text: string): Thenable<boolean> {
  const last = document.lineCount - 1;
  const edit = new vscode.WorkspaceEdit();
  edit.replace(document.uri, new vscode.Range(0, 0, last, document.lineAt(last).text.length), text);
  return vscode.workspace.applyEdit(edit);
}

/**
 * Draws frames into a block of lines in the live document and guarantees the original code comes back:
 * on restore, before every save, and (through the stored snapshot) after a crash.
 *
 * The block is never trusted to be where it was. Every write first checks that the document still
 * holds exactly what the game last put there; if anything else changed it, the game stops and the
 * block is located by its content before the code is put back.
 */
export class EditorRenderer {
  readonly document: vscode.TextDocument;
  readonly rows: number;
  /** Called once when the game can no longer safely draw. The owner should stop the game. */
  onLost: (reason: string) => void = () => undefined;

  private snapshot: Snapshot;
  private originalText: string;
  private wasDirty: boolean;
  /** The frame currently in the document, or undefined while the block holds the real code. */
  private shown: string[] | undefined;
  /** A frame whose edit has been sent but not yet confirmed. */
  private inFlight: string[] | undefined;
  /** The last frame ever written, for finding copies of it in other documents (Save As, rename). */
  private lastFrame: string[] | undefined;
  /** One list of decoration types per layer: text colours, then (optionally) background colours. */
  private readonly layers: vscode.TextEditorDecorationType[][];
  /** Which types currently have ranges, so unused colours cost nothing per frame. */
  private readonly inUse: boolean[][];
  private readonly subscriptions: vscode.Disposable[] = [];
  private readonly heartbeat: ReturnType<typeof setInterval>;
  private pending: Promise<unknown> = Promise.resolve();
  private restoring: Promise<void> | undefined;
  private saving = false;
  private savingTimer: ReturnType<typeof setTimeout> | undefined;
  private finished = false;
  private disposed = false;
  private lost = false;
  private failedDraws = 0;
  private unguardedSaves = 0;

  static async start(
    context: vscode.ExtensionContext,
    editor: vscode.TextEditor,
    maxRows: number,
    palettes: Palettes,
  ): Promise<EditorRenderer> {
    const renderer = new EditorRenderer(context, editor, maxRows, palettes);
    try {
      await renderer.persist();
    } catch (error) {
      renderer.dispose();
      throw error;
    }
    return renderer;
  }

  private constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly editor: vscode.TextEditor,
    maxRows: number,
    palettes: Palettes,
  ) {
    this.document = editor.document;
    this.originalText = this.document.getText();
    this.wasDirty = this.document.isDirty;
    const firstVisible = editor.visibleRanges[0]?.start.line ?? 0;
    const { startLine, lineCount } = chooseBlock(firstVisible, this.document.lineCount, maxRows);
    this.rows = lineCount;
    this.snapshot = this.capture(startLine);

    const css = ([r, g, b]: Rgb) => `rgb(${r}, ${g}, ${b})`;
    this.layers = [palettes.foreground.map((c) => vscode.window.createTextEditorDecorationType({ color: css(c) }))];
    if (palettes.background) {
      // The background is injected through textDecoration so it is styled on the text itself.
      // A real backgroundColor decoration makes VS Code build a separate overlay element for every
      // range, which cut the frame rate to about 8 per second.
      this.layers.push(
        palettes.background.map((c) => vscode.window.createTextEditorDecorationType({ textDecoration: `none; background-color: ${css(c)}` })),
      );
    }
    this.inUse = this.layers.map((layer) => layer.map(() => false));

    this.subscriptions.push(
      vscode.workspace.onWillSaveTextDocument((e) => this.beforeSave(e)),
      vscode.workspace.onDidSaveTextDocument((document) => {
        if (document === this.document) void this.afterSave();
      }),
      vscode.workspace.onDidChangeTextDocument((e) => {
        if (e.document === this.document && !this.finished && !this.saving && !this.blockIntact()) {
          this.lose('something else changed the lines the game was using');
        }
      }),
    );
    this.heartbeat = setInterval(() => void this.persist().then(undefined, () => undefined), HEARTBEAT_MS);
    editor.revealRange(new vscode.Range(startLine, 0, startLine, 0), vscode.TextEditorRevealType.AtTop);
  }

  get startLine(): number {
    return this.snapshot.startLine;
  }

  private capture(startLine: number): Snapshot {
    const lines: string[] = [];
    for (let i = 0; i < this.rows; i++) lines.push(this.document.lineAt(startLine + i).text);
    return { uri: this.document.uri.toString(), startLine, lines };
  }

  private persist(): Thenable<void> {
    const stored: StoredSnapshot = { ...this.snapshot, alive: Date.now() };
    return this.context.globalState.update(KEY_PREFIX + stored.uri, stored);
  }

  private holds(lines: string[]): boolean {
    const start = this.snapshot.startLine;
    if (start + lines.length > this.document.lineCount) return false;
    for (let i = 0; i < lines.length; i++) if (this.document.lineAt(start + i).text !== lines[i]) return false;
    return true;
  }

  /** True while the block holds exactly what the game expects: its last frame, or the real code. */
  private blockIntact(): boolean {
    return this.holds(this.shown ?? this.snapshot.lines) || (this.inFlight !== undefined && this.holds(this.inFlight));
  }

  private lose(reason: string): void {
    if (this.lost || this.finished) return;
    this.lost = true;
    this.onLost(reason);
  }

  /**
   * Writes one frame. `lines` must have exactly `rows` entries, and `runs` one entry per layer
   * (see Palettes), each indexed by palette colour. Skipped while a save is in progress.
   */
  draw(lines: string[], runs: Run[][][]): Promise<boolean> {
    if (this.finished || this.saving || this.lost) return Promise.resolve(false);
    if (!this.blockIntact()) {
      this.lose('something else changed the lines the game was using');
      return Promise.resolve(false);
    }
    const done = this.write(lines, runs);
    // Everything that must not overlap a frame edit waits on this, and sees its outcome.
    this.pending = done.catch(() => undefined);
    return done;
  }

  private async write(lines: string[], runs: Run[][][]): Promise<boolean> {
    const top = this.snapshot.startLine;
    const last = top + this.rows - 1;
    this.inFlight = lines;
    let ok = false;
    try {
      // The edit carries the document version, so VS Code rejects it if anything changed meanwhile.
      ok = await this.editor.edit(
        (b) => b.replace(new vscode.Range(top, 0, last, this.document.lineAt(last).text.length), lines.join('\n')),
        { undoStopBefore: false, undoStopAfter: false },
      );
    } catch {
      // The editor was closed under us.
    }
    this.inFlight = undefined;
    if (!ok) {
      if (++this.failedDraws > MAX_FAILED_DRAWS) this.lose('the file could not be written to');
      return false;
    }
    this.failedDraws = 0;
    this.shown = lines;
    this.lastFrame = lines;
    if (this.finished) return false;
    this.layers.forEach((layer, l) => {
      for (let c = 0; c < layer.length; c++) {
        const used = runs[l][c].length > 0;
        if (!used && !this.inUse[l][c]) continue;
        this.inUse[l][c] = used;
        this.editor.setDecorations(
          layer[c],
          runs[l][c].map((run) => new vscode.Range(top + run.row, run.start, top + run.row, run.end)),
        );
      }
    });
    return true;
  }

  /**
   * Replaces the game's frame in `document` with the real code, finding the frame by its content.
   * Resolves true when the document holds no frame of ours afterwards.
   */
  private async putBack(document: vscode.TextDocument): Promise<boolean> {
    const own = document === this.document;
    for (let attempt = 0; attempt < 3; attempt++) {
      const frame = own ? this.shown : this.lastFrame;
      if (!frame) return true;
      const at = findBlock(allLines(document), frame, this.snapshot.startLine);
      // In our own document a frame that cannot be found intact is a failure; elsewhere it just
      // means that document has no copy of it.
      if (at < 0) return !own;
      if (await replaceLines(document, at, frame.length, this.snapshot.lines)) {
        if (own) {
          this.shown = undefined;
          this.snapshot = { ...this.snapshot, startLine: at };
        }
        return true;
      }
    }
    return false;
  }

  private beforeSave(e: vscode.TextDocumentWillSaveEvent): void {
    if (this.disposed) return;
    if (e.document === this.document) {
      // Pause drawing and put the real code back before anything is written to disk. The restore is
      // applied here, not returned as edits: VS Code drops returned edits if the document changed
      // after the save began, and a frame edit is usually still in flight.
      this.saving = true;
      clearTimeout(this.savingTimer);
      this.savingTimer = setTimeout(() => void this.afterSave(), 3000);
      e.waitUntil(this.pending.then(() => this.putBack(this.document)));
    } else if (this.lastFrame && findBlock(allLines(e.document), this.lastFrame, this.snapshot.startLine) >= 0) {
      // Save As writes a copy of the buffer under another name; clean the copy too.
      e.waitUntil(this.putBack(e.document));
    }
  }

  /** Runs once a save has finished, or three seconds after one began without finishing. */
  private async afterSave(): Promise<void> {
    if (this.disposed) return;
    clearTimeout(this.savingTimer);
    // A save that skipped the guard never set this. Pause drawing, and the foreign-change check,
    // while the block is put right.
    this.saving = true;
    await this.pending;
    if (this.shown) {
      // The save went ahead without the guard (Save without Formatting, or the guard timed out),
      // so the frame is on disk. Put the code back and save again; that save runs this method
      // again and resumes the game.
      if ((await this.putBack(this.document)) && this.unguardedSaves++ < 2 && (await this.document.save())) return;
      this.saving = false;
      this.lose('the game picture could not be kept out of a save');
      return;
    }
    if (this.finished) return;
    // The document now holds only real code, possibly reshaped by format-on-save. Take it as the
    // new original instead of trusting the old snapshot.
    const { startLine, lineCount } = chooseBlock(this.snapshot.startLine, this.document.lineCount, this.rows);
    if (lineCount !== this.rows) {
      this.saving = false;
      this.lose('the file became too short during a save');
      return;
    }
    this.snapshot = this.capture(startLine);
    this.originalText = this.document.getText();
    this.wasDirty = this.document.isDirty;
    await this.persist().then(undefined, () => undefined);
    this.saving = false;
  }

  /** Puts the original code back and forgets the snapshot. Safe to call more than once. */
  restore(): Promise<void> {
    if (!this.restoring) {
      this.finished = true;
      this.restoring = this.doRestore();
    }
    return this.restoring;
  }

  private async doRestore(): Promise<void> {
    clearTimeout(this.savingTimer);
    await this.pending;
    let clean = false;
    try {
      if (this.document.isClosed) {
        clean = await this.cleanCopies();
      } else if (await this.putBack(this.document)) {
        clean = true;
        await this.clearModifiedFlag();
      } else {
        clean = await this.askUser();
      }
    } finally {
      // The save guard stays alive until the code is back; only now is it safe to drop it.
      this.dispose();
      // The stored snapshot is the last copy of the user's lines. Keep it unless the restore is known good.
      if (clean) await this.context.globalState.update(KEY_PREFIX + this.snapshot.uri, undefined);
    }
  }

  /**
   * The game's document is gone (closed, renamed, or an untitled buffer saved under a name). If its
   * content lives on in another open document, clean the frame out of that one.
   */
  private async cleanCopies(): Promise<boolean> {
    if (!this.lastFrame) return true;
    for (let pass = 0; pass < 2; pass++) {
      for (const document of vscode.workspace.textDocuments) {
        if (document.isClosed || findBlock(allLines(document), this.lastFrame, this.snapshot.startLine) < 0) continue;
        const wasDirty = document.isDirty;
        if (!(await this.putBack(document))) return false;
        if (!wasDirty && !document.isUntitled) await document.save();
      }
      // A renamed or newly saved file can take a moment to open.
      if (pass === 0) await new Promise((resolve) => setTimeout(resolve, 1500));
    }
    return true;
  }

  /**
   * The text is back to what it was, but VS Code still flags the tab as modified. If the file was
   * clean when the game started, reloading it from disk clears that without writing anything.
   */
  private async clearModifiedFlag(): Promise<void> {
    const document = this.document;
    if (this.wasDirty || document.isUntitled || !document.isDirty) return;
    if (document.getText() !== this.originalText) return;
    if (vscode.window.activeTextEditor?.document !== document) return;
    await vscode.commands.executeCommand('workbench.action.files.revert', document.uri);
    // Reverting trusts the disk. If the disk did not hold the original after all, put it back.
    if (!document.isClosed && document.getText() !== this.originalText) await replaceAll(document, this.originalText);
  }

  /** The frame is not where the game left it, so nothing was written. Let the user decide. */
  private async askUser(): Promise<boolean> {
    const restoreAll = 'Restore Whole File';
    const show = 'Show Original Code';
    const choice = await vscode.window.showWarningMessage(
      'DOOM in Editor could not find its picture where it left it, so it has not changed the file. ' +
        'You can restore the whole file to how it was when the game started (or was last saved), or open that version in a new tab to compare.',
      { modal: true },
      restoreAll,
      show,
    );
    if (choice === restoreAll) return !this.document.isClosed && (await replaceAll(this.document, this.originalText));
    if (choice === show) {
      const copy = await vscode.workspace.openTextDocument({ content: this.originalText, language: this.document.languageId });
      await vscode.window.showTextDocument(copy, vscode.ViewColumn.Beside);
      return true;
    }
    return false;
  }

  private dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    clearTimeout(this.savingTimer);
    clearInterval(this.heartbeat);
    for (const layer of this.layers) for (const type of layer) type.dispose();
    for (const subscription of this.subscriptions) subscription.dispose();
  }

  /** Stops drawing without restoring, leaving the stored snapshot behind. Only for testing crash recovery. */
  async abandon(): Promise<void> {
    this.finished = true;
    await this.pending;
    this.dispose();
  }
}

let retryTimer: ReturnType<typeof setTimeout> | undefined;

/**
 * Called on activation. If a previous game ended without restoring (crash, window reload, quit) and
 * a buffer still shows a frame, puts the original code back. A snapshot is only deleted once the
 * file is known to be clean; `force` skips the check for a game still running in another window.
 */
export async function recoverInterrupted(context: vscode.ExtensionContext, force = false): Promise<number> {
  let recovered = 0;
  let retry = false;
  for (const key of context.globalState.keys()) {
    if (!key.startsWith(KEY_PREFIX)) continue;
    const stored = context.globalState.get<StoredSnapshot>(key);
    if (!stored) continue;
    const forget = () => context.globalState.update(key, undefined);
    if (!force && Date.now() - stored.alive < OWNER_ALIVE_MS) {
      // Either a game is running in another window, or it died moments ago. Look again shortly.
      retry = true;
      continue;
    }
    let document: vscode.TextDocument;
    try {
      document = await vscode.workspace.openTextDocument(vscode.Uri.parse(stored.uri));
    } catch {
      // Unreachable for now (unmounted drive, remote file, deleted). Keep the lines for a week.
      if (Date.now() - stored.alive > MAX_AGE_MS) await forget();
      continue;
    }
    const lines = allLines(document);
    if (!hasFrameLines(lines)) {
      await forget();
      continue;
    }
    const count = stored.lines.length;
    const expected = lines.slice(stored.startLine, stored.startLine + count);
    const at = expected.length === count && looksLikeFrame(expected) ? stored.startLine : findFrameRun(lines, count);
    if (at >= 0 && (await replaceLines(document, at, count, stored.lines))) {
      recovered++;
      await forget();
      continue;
    }
    if (at >= 0) continue;
    // There are frame leftovers but not in a shape that can be replaced safely. Hand the lines over.
    const show = 'Show Saved Code';
    const discard = 'Discard';
    void vscode.window
      .showWarningMessage(
        `DOOM in Editor: ${vscode.workspace.asRelativePath(document.uri)} still contains part of a game picture that could not be replaced automatically.`,
        show,
        discard,
      )
      .then(async (choice) => {
        if (choice === show) {
          const copy = await vscode.workspace.openTextDocument({ content: stored.lines.join('\n'), language: document.languageId });
          await vscode.window.showTextDocument(copy, vscode.ViewColumn.Beside);
        } else if (choice === discard) {
          await forget();
        }
      });
  }
  if (retry) {
    clearTimeout(retryTimer);
    retryTimer = setTimeout(() => void recoverInterrupted(context), OWNER_ALIVE_MS + 2000);
  }
  if (recovered > 0) {
    void vscode.window.showInformationMessage(
      `DOOM in Editor: restored your code in ${recovered} file${recovered === 1 ? '' : 's'} after an interrupted game.`,
    );
  }
  return recovered;
}
