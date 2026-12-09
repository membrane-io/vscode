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
import { EditorActivation } from '../../../../platform/editor/common/editor.js';
import { IFileService } from '../../../../platform/files/common/files.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { EditorResourceAccessor } from '../../../common/editor.js';
import { EditorInput } from '../../../common/editor/editorInput.js';
import { setMembraneGroupResolver } from '../../../services/editor/common/editorGroupFinder.js';
import { IContentPart, IEditorGroup, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';

/** The API of the editor surfaces on the window, for the page that holds the workbench. */
export interface IMembraneEditorSurfaces {
	/**
	 * Make a surface in `container`, and open `uri` in it when it is given. The surface calls
	 * `onDidChangeFile` when its editor shows another file, for example after a go to definition.
	 */
	create(id: string, container: HTMLElement, uri?: string, onDidChangeFile?: (uri: string) => void): void;
	/** Open `uri` in the surface `id`. The surface does not take the focus. */
	open(id: string, uri: string): Promise<void>;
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
	/** The file that the editor of the surface shows. */
	uri: URI | undefined;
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

	constructor(
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
		@IFileService private readonly fileService: IFileService,
	) {
		super();
		this._register(setMembraneGroupResolver(resource => this.groupFor(resource)));
		const api: IMembraneEditorSurfaces = {
			create: (id, container, uri, onDidChangeFile) => this.create(id, container, uri, onDidChangeFile),
			open: (id, uri) => this.open(id, uri),
			focus: id => this.focus(id),
			layout: id => this.layout(id),
			close: id => this.close(id),
			ids: () => [...this.surfaces.keys()],
		};
		(mainWindow as unknown as { membraneEditorSurfaces?: IMembraneEditorSurfaces }).membraneEditorSurfaces = api;
		this._register({ dispose: () => { for (const id of [...this.surfaces.keys()]) { this.close(id); } } });
	}

	private create(id: string, container: HTMLElement, uri?: string, onDidChangeFile?: (uri: string) => void): void {
		this.close(id);
		const disposables = new DisposableStore();
		// Gaze draws the file tabs of a program, so a surface shows no tabs.
		const part = this.editorGroupsService.createEditorPart({ container, label: id, partOptions: { showTabs: 'none' } });
		const surface: ISurface = { part, container, disposables, uri: uri ? URI.parse(uri) : undefined };
		disposables.add(part.onWillClose(() => this.surfaces.delete(id)));
		disposables.add(part.activeGroup.onDidActiveEditorChange(() => {
			const resource = EditorResourceAccessor.getCanonicalUri(part.activeGroup.activeEditor);
			if (resource && resource.toString() !== surface.uri?.toString()) {
				surface.uri = resource;
				onDidChangeFile?.(resource.toString());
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
		// After a reload, the page opens the surfaces before the extension registers the file system of
		// the programs. Without a provider, VS Code makes an editor that cannot load the file.
		await this.whenProvider(resource);
		if (this.surfaces.get(id) !== surface || surface.uri.toString() !== resource.toString()) {
			return; // the surface closed or opened another file while it waited
		}
		// Gaze does not show the main part. An editor of the same file in the main part closes, so the file
		// shows in one place. When that editor was the active editor of VS Code, the editor of the surface
		// becomes the active editor: the code lenses, the review and the selection actions follow it.
		const mainEditors = this.mainPartEditorsOf(resource);
		const wasActive = mainEditors.some(({ group, editor }) => group === this.editorGroupsService.activeGroup && group.activeEditor === editor);
		// Else the page opens a file in a surface when gaze shows a tile. The focus stays where the user put
		// it, so the active editor of VS Code changes only when the user clicks into a surface.
		await this.editorService.openEditor({
			resource,
			options: wasActive
				? { pinned: true, activation: EditorActivation.ACTIVATE }
				: { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE },
		}, surface.part.activeGroup);
		for (const { group, editor } of mainEditors) {
			// The surface shows the same model, so a file with changes closes with no question.
			await group.closeEditor(editor, { preserveFocus: true });
		}
	}

	/** The editors of the main part that show `resource`, with their groups. */
	private mainPartEditorsOf(resource: URI): { group: IEditorGroup; editor: EditorInput }[] {
		const editors: { group: IEditorGroup; editor: EditorInput }[] = [];
		for (const group of this.editorGroupsService.mainPart.groups) {
			for (const editor of group.editors) {
				if (EditorResourceAccessor.getCanonicalUri(editor)?.toString() === resource.toString()) {
					editors.push({ group, editor });
				}
			}
		}
		return editors;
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
	 * The group for an editor of `resource` that a caller opens with no group, for example the extension
	 * or a go to definition: the group of the surface of the program of the file. The id of a surface is
	 * the name of its program. A surface can show a file of another program, so a match by the id comes
	 * before a match by the file that a surface shows. A file of a program with no surface goes to the
	 * main part, and gaze opens a tile for its program. Another file goes to the active group.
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
		for (const surface of this.surfaces.values()) {
			if (surface.uri && programOf(surface.uri) === program) {
				return surface.part.activeGroup;
			}
		}
		return this.editorGroupsService.mainPart.activeGroup;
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
		surface.part.close();
		surface.disposables.dispose();
	}
}

registerWorkbenchContribution2(MembraneEditorSurfaces.ID, MembraneEditorSurfaces, WorkbenchPhase.AfterRestored);
