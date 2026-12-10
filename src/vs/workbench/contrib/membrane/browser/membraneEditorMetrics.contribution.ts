/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, DisposableMap, DisposableStore } from '../../../../base/common/lifecycle.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { isCodeEditor, ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { mainWindow } from '../../../../base/browser/window.js';
import { EditorOption } from '../../../../editor/common/config/editorOptions.js';

// Sends the metrics of each visible text editor to gaze, so that gaze can draw its overlays (the code
// lenses, the review buttons) over each editor surface. Each report holds the URI of the file of its editor,
// and gaze keeps the last report of each file.
export class MembraneEditorMetricsContribution extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.membraneEditorMetrics';

	/** The listeners of each visible code editor. */
	private readonly _editors = this._register(new DisposableMap<ICodeEditor, DisposableStore>());

	constructor(
		@IEditorService private readonly editorService: IEditorService,
	) {
		super();
		this._syncEditors();
		this._register(this.editorService.onDidVisibleEditorsChange(() => this._syncEditors()));
	}

	private _sendMetricsSync(metrics: object | null): void {
		if (!metrics) {
			return;
		}
		mainWindow.dispatchEvent(new CustomEvent('membrane:editorMetricsSync', {
			detail: { messageType: 'editorMetricsUpdate', ...metrics }
		}));
	}

	/** Listen to each visible code editor, and stop the listeners of each editor that is not visible. */
	private _syncEditors(): void {
		const visible = new Set(this.editorService.visibleTextEditorControls.filter(isCodeEditor));
		for (const editor of [...this._editors.keys()]) {
			if (!visible.has(editor)) {
				this._editors.deleteAndDispose(editor);
			}
		}
		for (const editor of visible) {
			if (!this._editors.has(editor)) {
				this._editors.set(editor, this._listen(editor));
			}
		}
	}

	private _listen(editor: ICodeEditor): DisposableStore {
		const store = new DisposableStore();
		const sendMetrics = () => this._sendMetricsSync(this._gatherMetrics(editor));
		sendMetrics();
		store.add(editor.onDidChangeModel(sendMetrics));
		store.add(editor.onDidScrollChange(sendMetrics));
		store.add(editor.onDidChangeViewZones(sendMetrics));
		store.add(editor.onDidLayoutChange(sendMetrics));
		store.add(editor.onDidChangeHiddenAreas(sendMetrics));
		store.add(editor.onDidChangeConfiguration(sendMetrics));
		store.add(editor.onDidChangeCursorSelection(sendMetrics));
		store.add(editor.onDidChangeModelContent(sendMetrics));
		return store;
	}

	private _gatherMetrics(editor: ICodeEditor) {
		const model = editor.getModel();
		if (!model) {
			return null;
		}

		const visibleRanges = editor.getVisibleRanges();
		const firstVisibleLine = visibleRanges[0]?.startLineNumber ?? 1;
		const lastVisibleLine = visibleRanges[visibleRanges.length - 1]?.endLineNumber ?? 1;
		const layoutInfo = editor.getLayoutInfo();
		const lineCount = model.getLineCount();
		const startLine = Math.max(1, firstVisibleLine - 20);
		const endLine = Math.min(lineCount, lastVisibleLine + 20);
		const selection = editor.getSelection();

		const isLineVisible = (line: number): boolean => {
			return visibleRanges.some(range =>
				line >= range.startLineNumber && line <= range.endLineNumber
			);
		};

		const linePositions: Array<{ line: number; top: number; bottom: number }> = [];
		for (let line = startLine; line <= endLine; line++) {
			if (isLineVisible(line)) {
				linePositions.push({
					line,
					top: editor.getTopForLineNumber(line),
					bottom: editor.getBottomForLineNumber(line),
				});
			}
		}

		const hasSelection = selection && (
			selection.selectionStartLineNumber !== selection.positionLineNumber ||
			selection.selectionStartColumn !== selection.positionColumn
		);

		let selectionData = undefined;
		if (hasSelection) {
			const startLineNum = Math.min(selection.selectionStartLineNumber, selection.positionLineNumber);
			const endLineNum = Math.max(selection.selectionStartLineNumber, selection.positionLineNumber);

			let minLeft = Infinity;
			let maxRight = 0;
			for (let line = startLineNum; line <= endLineNum; line++) {
				let lineStartCol: number;
				let lineEndCol: number;

				if (line === selection.selectionStartLineNumber && line === selection.positionLineNumber) {
					lineStartCol = Math.min(selection.selectionStartColumn, selection.positionColumn);
					lineEndCol = Math.max(selection.selectionStartColumn, selection.positionColumn);
				} else if (line === startLineNum) {
					const startCol = line === selection.selectionStartLineNumber ? selection.selectionStartColumn : selection.positionColumn;
					lineStartCol = startCol;
					lineEndCol = model.getLineMaxColumn(line);
				} else if (line === endLineNum) {
					const endCol = line === selection.positionLineNumber ? selection.positionColumn : selection.selectionStartColumn;
					lineStartCol = 1;
					lineEndCol = endCol;
				} else {
					lineStartCol = 1;
					lineEndCol = model.getLineMaxColumn(line);
				}

				const leftOffset = editor.getOffsetForColumn(line, lineStartCol);
				const rightOffset = editor.getOffsetForColumn(line, lineEndCol);
				if (leftOffset !== -1) {
					minLeft = Math.min(minLeft, leftOffset);
				}
				if (rightOffset !== -1) {
					maxRight = Math.max(maxRight, rightOffset);
				}
			}

			selectionData = {
				selectionStartLineNumber: selection.selectionStartLineNumber,
				selectionStartColumn: selection.selectionStartColumn,
				positionLineNumber: selection.positionLineNumber,
				positionColumn: selection.positionColumn,
				visualLeft: minLeft !== Infinity ? minLeft : undefined,
				visualRight: maxRight > 0 ? maxRight : undefined,
			};
		}

		const fontInfo = editor.getOption(EditorOption.fontInfo);

		return {
			uri: model.uri.toString(),
			scrollTop: editor.getScrollTop(),
			scrollLeft: editor.getScrollLeft(),
			firstVisibleLine,
			firstLineTop: editor.getTopForLineNumber(firstVisibleLine),
			lastVisibleLine,
			contentLeft: layoutInfo.contentLeft,
			contentWidth: layoutInfo.contentWidth,
			charWidth: fontInfo.typicalHalfwidthCharacterWidth,
			editorTop: this._editorTopInWorkbench(editor),
			lineCount,
			linePositions,
			...(selectionData && { selection: selectionData }),
		};
	}

	/** Monaco widget top relative to the workbench hole Gaze sizes (tabs/breadcrumbs sit above it). */
	private _editorTopInWorkbench(editor: ICodeEditor): number {
		const editorDom = editor.getDomNode();
		if (!editorDom) {
			return 0;
		}
		const workbench = editorDom.closest('.monaco-workbench') ?? editorDom;
		return editorDom.getBoundingClientRect().top - workbench.getBoundingClientRect().top;
	}
}

// MEMBRANE: Firefox gives no idle time while gaze paints, so a contribution of the phase AfterRestored came about
// 100 s after the load.
registerWorkbenchContribution2(
	MembraneEditorMetricsContribution.ID,
	MembraneEditorMetricsContribution,
	WorkbenchPhase.BlockRestore
);
