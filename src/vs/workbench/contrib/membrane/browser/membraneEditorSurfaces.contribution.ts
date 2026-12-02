/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// MEMBRANE: an editor surface is an editor part in a container of the page. Gaze places one surface
// in each program tile, so several programs show their code at the same time. All the surfaces share
// one workbench: one extension host, one TypeScript server and one set of models.

import { mainWindow } from '../../../../base/browser/window.js';
import { Disposable, DisposableStore } from '../../../../base/common/lifecycle.js';
import { URI } from '../../../../base/common/uri.js';
import { EditorActivation } from '../../../../platform/editor/common/editor.js';
import { IWorkbenchContribution, registerWorkbenchContribution2, WorkbenchPhase } from '../../../common/contributions.js';
import { IContentPart, IEditorGroupsService } from '../../../services/editor/common/editorGroupsService.js';
import { IEditorService } from '../../../services/editor/common/editorService.js';

/** The API of the editor surfaces on the window, for the page that holds the workbench. */
export interface IMembraneEditorSurfaces {
	/** Make a surface in `container`, and open `uri` in it when it is given. */
	create(id: string, container: HTMLElement, uri?: string): void;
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
}

class MembraneEditorSurfaces extends Disposable implements IWorkbenchContribution {

	static readonly ID = 'workbench.contrib.membraneEditorSurfaces';

	private readonly surfaces = new Map<string, ISurface>();

	constructor(
		@IEditorGroupsService private readonly editorGroupsService: IEditorGroupsService,
		@IEditorService private readonly editorService: IEditorService,
	) {
		super();
		const api: IMembraneEditorSurfaces = {
			create: (id, container, uri) => this.create(id, container, uri),
			open: (id, uri) => this.open(id, uri),
			focus: id => this.focus(id),
			layout: id => this.layout(id),
			close: id => this.close(id),
			ids: () => [...this.surfaces.keys()],
		};
		(mainWindow as unknown as { membraneEditorSurfaces?: IMembraneEditorSurfaces }).membraneEditorSurfaces = api;
		this._register({ dispose: () => { for (const id of [...this.surfaces.keys()]) { this.close(id); } } });
	}

	private create(id: string, container: HTMLElement, uri?: string): void {
		this.close(id);
		const disposables = new DisposableStore();
		// Gaze draws the file tabs of a program, so a surface shows no tabs.
		const part = this.editorGroupsService.createEditorPart({ container, label: id, partOptions: { showTabs: 'none' } });
		disposables.add(part.onWillClose(() => this.surfaces.delete(id)));
		this.surfaces.set(id, { part, container, disposables });
		this.layout(id);
		if (uri) {
			void this.open(id, uri);
		}
	}

	private async open(id: string, uri: string): Promise<void> {
		const surface = this.surfaces.get(id);
		if (!surface) {
			return;
		}
		// The page opens a file in a surface when gaze shows a tile. The focus stays where the user put it,
		// so the active editor of VS Code changes only when the user clicks into a surface.
		await this.editorService.openEditor({ resource: URI.parse(uri), options: { pinned: true, preserveFocus: true, activation: EditorActivation.PRESERVE } }, surface.part.activeGroup);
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
