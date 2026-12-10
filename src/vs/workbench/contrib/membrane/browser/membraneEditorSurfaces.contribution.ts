/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// MEMBRANE: an editor surface is an editor part in a container of the page. Gaze places one surface
// in each program tile, so several programs show their code at the same time. All the surfaces share
// one workbench: one extension host, one TypeScript server and one set of models.

import { mainWindow } from '../../../../base/browser/window.js';
import { Event } from '../../../../base/common/event.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { getCodeEditor, ICodeEditor } from '../../../../editor/browser/editorBrowser.js';
import { ICodeEditorService } from '../../../../editor/browser/services/codeEditorService.js';
import { ICodeEditorViewState } from '../../../../editor/common/editorCommon.js';
import { DefinitionAction } from '../../../../editor/contrib/gotoSymbol/browser/goToCommands.js';
import { EditorContextKeys } from '../../../../editor/common/editorContextKeys.js';
import { localize2 } from '../../../../nls.js';
import { MenuId, registerAction2 } from '../../../../platform/actions/common/actions.js';
import { ContextKeyExpr } from '../../../../platform/contextkey/common/contextkey.js';
import { EditorActivation, IResourceEditorInput, ITextResourceEditorInput } from '../../../../platform/editor/common/editor.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorResourceAccessor, isDiffEditorInput, SideBySideEditor } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { setMembraneGroupResolver } from '../../../services/editor/common/editorGroupFinder.js';
import { IContentPart, IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';
import { ILifecycleService, LifecyclePhase } from '../../../services/lifecycle/common/lifecycle.js';

/** The API of the editor surfaces on the window, for the page that holds the workbench. */
export interface IMembraneEditorSurfaces {
	/**
	 * Make a surface in `container`, and open `uri` in it when it is given. The surface calls
	 * `onDidChangeFile` when its editor shows another file, for example after a go to definition. For a
	 * diff, `uri` is the modified file (the primary side) and `diff` is true.
	 */
	create(id: string, container: HTMLElement, uri?: string, onDidChangeFile?: (uri: string, diff: boolean) => void): void;
	/** Open `uri` in the surface `id`. A diff that the surface shows closes. The surface does not take the focus. */
	open(id: string, uri: string): Promise<void>;
	/**
	 * Open a diff of `original` (the left side) and `modified` (the right side) in the surface `id`, with the title
	 * `label`. The surface then reports `modified` with the diff flag.
	 */
	openDiff(id: string, original: string, modified: string, label: string): Promise<void>;
	/** Give the focus to the editor of the surface `id`. */
	focus(id: string): void;
	/** Lay out the surface `id` at the size of its container. */
	layout(id: string): void;
	/** Close the surface `id`. */
	close(id: string): void;
	/** The ids of the surfaces. */
	ids(): string[];
}

interface ISurface {
	readonly part: IContentPart;
	readonly container: HTMLElement;
	readonly disposables: DisposableStore;
	/** The file that the editor of the surface shows. For a diff, the modified file. */
	uri: URI | undefined;
	/** True when the editor of the surface shows a diff. */
	diff: boolean;
}

/**
 * The schemes of the files of the programs: the files (`memfs`) and their earlier versions
 * (`historyfs`). Each surface shows the files of one program.
 */
const PROGRAM_SCHEMES = ['memfs', 'historyfs'];

/** The program of a file of a program: the first folder of its path, for example `hello-world`. */
function programOf(resource: URI): string | undefined {
	return PROGRAM_SCHEMES.includes(resource.scheme) ? resource.path.split('/')[1] : undefined;
}

class MembraneEditorSurfaces extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.membraneEditorSurfaces';

	private readonly surfaces = new Map<string, ISurface>();

	/**
	 * A part that no tile shows. It keeps the editors with unsaved changes of each surface that closed, so the main
	 * part never gets them as its active editors. The surface of the program takes an editor back when it opens the file.
	 */
	private parking: IContentPart | undefined;

	constructor(
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileService private readonly fileService: IFileService,
		@ICodeEditorService codeEditorService: ICodeEditorService,
		@ILifecycleService lifecycleService: ILifecycleService,
	) {
		super();
		this._register(setMembraneGroupResolver(resource => this.groupFor(resource)));
		// This handler comes before the handlers of the workbench, so it decides each open that an editor starts.
		this._register(codeEditorService.registerCodeEditorOpenHandler((input, source, sideBySide) => this.openFromEditor(input, source, sideBySide)));
		const api: IMembraneEditorSurfaces = {
			create: (id, container, uri, onDidChangeFile) => this.create(id, container, uri, onDidChangeFile),
			open: (id, uri) => this.open(id, uri),
			openDiff: (id, original, modified, label) => this.openDiff(id, original, modified, label),
			focus: id => this.focus(id),
			layout: id => this.layout(id),
			close: id => this.close(id),
			ids: () => [...this.surfaces.keys()],
		};
		// The page makes the surfaces after the editor parts restored their editors.
		void lifecycleService.when(LifecyclePhase.Restored).then(() => {
			if (!this._store.isDisposed) {
				(mainWindow as unknown as { membraneEditorSurfaces?: IMembraneEditorSurfaces }).membraneEditorSurfaces = api;
			}
		});
		this._register({ dispose: () => { for (const id of [...this.surfaces.keys()]) { this.close(id); } } });
	}

	private create(id: string, container: HTMLElement, uri?: string, onDidChangeFile?: (uri: string, diff: boolean) => void): void {
		this.close(id);
		const disposables = new DisposableStore();
		// Gaze draws the file tabs of a program, so a surface shows no tabs.
		const part = this.editorGroupsService.createEditorPart({ container, label: id, partOptions: { showTabs: 'none' } });
		const surface: ISurface = { part, container, disposables, uri: uri ? URI.parse(uri) : undefined, diff: false };
		disposables.add(part.onWillClose(() => this.surfaces.delete(id)));
		disposables.add(part.activeGroup.onDidActiveEditorChange(() => {
			const editor = part.activeGroup.activeEditor;
			// A diff reports its modified file, so gaze shows the tab of that file and knows that a diff shows.
			const resource = EditorResourceAccessor.getCanonicalUri(editor, { supportSideBySide: SideBySideEditor.PRIMARY });
			const diff = isDiffEditorInput(editor);
			if (resource && (resource.toString() !== surface.uri?.toString() || diff !== surface.diff)) {
				surface.uri = resource;
				surface.diff = diff;
				onDidChangeFile?.(resource.toString(), diff);
			}
		}));
		this.surfaces.set(id, surface);
		this.layout(id);
		if (uri) {
			void this.open(id, uri);
		}
	}

	private async open(id: string, uri: string): Promise<void> {
		const resource = URI.parse(uri);
		const surface = this.surfaces.get(id);
		if (!surface) {
			return;
		}
		surface.uri = resource;
		surface.diff = false;
		// After a reload, the page opens the surfaces before the extension registers the file system of
		// the programs. Without a provider, VS Code makes an editor that cannot load the file.
		await this.whenProvider(resource);
		if (this.surfaces.get(id) !== surface || surface.uri.toString() !== resource.toString()) {
			return; // the surface closed or opened another file while it waited
		}
		// Gaze does not show the main part and the parking part. An editor of the same file there closes, so the
		// file shows in one place. When that editor was the active editor of VS Code, the editor of the surface
		// becomes the active editor: the code lenses, the review and the selection actions follow it.
		const mainEditors = this.hiddenEditorsOf(resource);
		const wasActive = mainEditors.some(({ group, editor }) => group === this.editorGroupsService.activeGroup && group.activeEditor === editor);
		// The editor of the surface takes the cursor and the scroll position of that editor, for example the
		// location of a definition in a program that had no surface.
		const viewState = mainEditors.map(({ group, editor }) => this.viewStateOf(group, editor)).find(state => !!state);
		// Else the page opens a file in a surface when gaze shows a tile. The focus stays where the user put
		// it, so the active editor of VS Code changes only when the user clicks into a surface.
		const input: ITextResourceEditorInput = {
			resource,
			options: wasActive
				? { pinned: true, activation: EditorActivation.ACTIVATE, viewState }
				: { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE, viewState },
		};
		await this.editorService.openEditor(input, surface.part.activeGroup);
		for (const { group, editor } of mainEditors) {
			// The surface shows the same model, so a file with changes closes with no question.
			await group.closeEditor(editor, { preserveFocus: true });
		}
	}

	private async openDiff(id: string, original: string, modified: string, label: string): Promise<void> {
		const surface = this.surfaces.get(id);
		if (!surface) {
			return;
		}
		const originalResource = URI.parse(original);
		const modifiedResource = URI.parse(modified);
		await this.whenProvider(originalResource);
		await this.whenProvider(modifiedResource);
		if (this.surfaces.get(id) !== surface) {
			return; // the surface closed while it waited
		}
		await this.editorService.openEditor({
			original: { resource: originalResource },
			modified: { resource: modifiedResource },
			label,
			options: { pinned: true },
		}, surface.part.activeGroup);
	}

	/** The editors of the main part and of the parking part that show `resource`, with their groups. */
	private hiddenEditorsOf(resource: URI): { group: IEditorGroup; editor: EditorInput }[] {
		const editors: { group: IEditorGroup; editor: EditorInput }[] = [];
		const groups = [...this.editorGroupsService.mainPart.groups, ...(this.parking?.groups ?? [])];
		for (const group of groups) {
			for (const editor of group.editors) {
				if (EditorResourceAccessor.getCanonicalUri(editor)?.toString() === resource.toString()) {
					editors.push({ group, editor });
				}
			}
		}
		return editors;
	}

	/** The cursor and the scroll position of `editor` when it is the active editor of `group`. */
	private viewStateOf(group: IEditorGroup, editor: EditorInput): ICodeEditorViewState | undefined {
		if (group.activeEditor !== editor) {
			return undefined;
		}
		return getCodeEditor(group.activeEditorPane?.getControl())?.saveViewState() ?? undefined;
	}

	/** The surface whose container holds the DOM node of `editor`, also for a peek editor or a side of a diff. */
	private surfaceOfEditor(editor: ICodeEditor): ISurface | undefined {
		const node = editor.getContainerDomNode();
		for (const surface of this.surfaces.values()) {
			if (surface.container.contains(node)) {
				return surface;
			}
		}
		return undefined;
	}

	/**
	 * Open the target of a navigation that the code editor `source` starts, for example a go to definition, a
	 * peek "open" or a link. The target opens in the surface of `source`, also a file of another program, so the
	 * user stays in the tile where the user works. A navigation to the side (`sideBySide`, for example "Go to
	 * Definition in Its Program") opens the file in the surface of its program. A program with no surface gets the
	 * file in the main part, and gaze opens a tile for the program. Returns null for a source outside the surfaces,
	 * so the next handler decides.
	 */
	private async openFromEditor(input: IResourceEditorInput, source: ICodeEditor | null, sideBySide?: boolean): Promise<ICodeEditor | null> {
		const from = source ? this.surfaceOfEditor(source) : undefined;
		if (!from) {
			return null;
		}
		const program = programOf(input.resource);
		const own = program ? this.surfaces.get(program) : undefined;
		const target = !sideBySide ? from.part.activeGroup : own?.part.activeGroup ?? this.editorGroupsService.mainPart.activeGroup;
		if (sideBySide && program && !own) {
			this.announceOpenInProgram(program, input.resource);
		}
		const pane = await this.editorService.openEditor(input, target);
		return getCodeEditor(pane?.getControl());
	}

	/** Wait until the file service has a provider for the scheme of `resource`. */
	private async whenProvider(resource: URI): Promise<void> {
		// The listener starts before the check, so a registration while the check runs is not missed.
		const registered = Event.toPromise(Event.filter(this.fileService.onDidChangeFileSystemProviderRegistrations, event => event.added && event.scheme === resource.scheme));
		// This activates the extension that declares `onFileSystem:<scheme>`.
		if (await this.fileService.canHandleResource(resource)) {
			registered.cancel();
			return;
		}
		await registered;
	}

	/**
	 * The group for an editor of `resource` that a caller opens with no group and that no code editor starts, for
	 * example the extension, the palette of gaze, a gref or an agent: the group of the surface of the program of the
	 * file. The id of a surface is the name of its program. A file of a program with no surface goes to the main
	 * part, and gaze opens a tile for its program. Another file goes to the active group. `openFromEditor` decides
	 * an open that a code editor starts.
	 */
	private groupFor(resource: URI): IEditorGroup | undefined {
		const program = programOf(resource);
		if (!program || this.surfaces.size === 0) {
			return undefined;
		}
		const own = this.surfaces.get(program);
		if (own) {
			return own.part.activeGroup;
		}
		this.announceOpenInProgram(program, resource);
		return this.editorGroupsService.mainPart.activeGroup;
	}

	/**
	 * Tell the page that VS Code opens `resource`, a file of `program`, in the main part, because no surface shows the
	 * program. The page asks gaze to open a tile for the program, and the surface of the tile takes the editor from the
	 * main part, with its cursor. So the page receives the file after the main part has its editor.
	 */
	private announceOpenInProgram(program: string, resource: URI): void {
		const announce = () => mainWindow.dispatchEvent(new CustomEvent('membrane:open-in-program', { detail: { program, uri: resource.toString() } }));
		const opened = () => this.editorGroupsService.mainPart.groups.some(group => group.editors.some(editor => EditorResourceAccessor.getCanonicalUri(editor)?.toString() === resource.toString()));
		const listener = this.editorService.onDidEditorsChange(() => {
			if (opened()) {
				listener.dispose();
				clearTimeout(timeout);
				announce();
			}
		});
		// An open that fails, for example of a file that does not exist, announces nothing.
		const timeout = setTimeout(() => listener.dispose(), 10_000);
	}

	/** The group of the parking part. The first call makes the part, in a container that does not show. */
	private parkingGroup(): IEditorGroup {
		if (!this.parking) {
			const container = mainWindow.document.createElement('div');
			container.style.display = 'none';
			mainWindow.document.body.append(container);
			this.parking = this.editorGroupsService.createEditorPart({ container, label: 'parking', partOptions: { showTabs: 'none' } });
			this._register({ dispose: () => { this.parking?.close(); container.remove(); } });
		}
		return this.parking.activeGroup;
	}

	private focus(id: string): void {
		this.surfaces.get(id)?.part.activeGroup.focus();
	}

	private layout(id: string): void {
		const surface = this.surfaces.get(id);
		if (!surface) {
			return;
		}
		const rect = surface.container.getBoundingClientRect();
		surface.part.layout(rect.width, rect.height, 0, 0);
	}

	private close(id: string): void {
		const surface = this.surfaces.get(id);
		if (!surface) {
			return;
		}
		this.surfaces.delete(id);
		// An editor with unsaved changes keeps its model and its changes in the parking part. The part closes the
		// other editors. So the main part gets no editor, and the active editor of VS Code does not move to a file
		// that no tile shows.
		for (const group of surface.part.groups) {
			const dirty = group.editors.filter(editor => editor.isDirty());
			if (dirty.length > 0) {
				group.moveEditors(dirty.map(editor => ({ editor, options: { inactive: true, preserveFocus: true } })), this.parkingGroup());
			}
		}
		surface.part.close();
		surface.disposables.dispose();
	}
}

/**
 * Go to the definition in the tile of the program of the file of the definition. A plain go to definition opens a
 * file of another program in the tile of the user. This action opens the definition to the side, and
 * `openFromEditor` sends an open to the side from a surface to the surface of the program of the file. VS Code's own
 * gestures for an open to the side do the same: Cmd+Alt+click (Ctrl+Alt+click on Windows and Linux) and
 * "Open Definition to the Side" (Cmd+K F12).
 */
registerAction2(class GoToDefinitionInItsProgramAction extends DefinitionAction {

	static readonly id = 'editor.action.membrane.revealDefinitionInItsProgram';

	constructor() {
		super({
			openToSide: true,
			openInPeek: false,
			muteMessage: false
		}, {
			id: GoToDefinitionInItsProgramAction.id,
			title: localize2('membrane.goToDefinitionInItsProgram', "Go to Definition in Its Program"),
			precondition: ContextKeyExpr.and(
				EditorContextKeys.hasDefinitionProvider,
				EditorContextKeys.isInEmbeddedEditor.toNegated()),
			menu: [{
				id: MenuId.EditorContext,
				group: 'navigation',
				order: 1.15
			}]
		});
	}
});

// MEMBRANE: the workbench makes a contribution of the phase AfterRestored in idle time. Firefox gives no idle time
// while gaze paints in each frame, so the surfaces came about 100 s after the load. This phase makes the
// contribution before the restore, and the API waits for the restore.
registerWorkbenchContribution2(MembraneEditorSurfaces.ID, MembraneEditorSurfaces, WorkbenchPhase.BlockRestore);
