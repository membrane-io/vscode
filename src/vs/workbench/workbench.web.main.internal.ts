/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!
//
// Do NOT change these exports in a way that something is removed unless
// intentional. These exports are used by web embedders and thus require
// an adoption when something changes.
//
// !!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!!

import './workbench.web.main.js';
import { create, commands, env, window, workspace, logger } from './browser/web.factory.js';
import { Menu } from './browser/web.api.js';
import { URI } from '../base/common/uri.js';
import { Event, Emitter } from '../base/common/event.js';
import { Disposable } from '../base/common/lifecycle.js';
import { GroupOrientation } from './services/editor/common/editorGroupsService.js';
import { RemoteAuthorityResolverError, RemoteAuthorityResolverErrorCode } from '../platform/remote/common/remoteAuthorityResolver.js';
import { LogLevel } from '../platform/log/common/log.js';

// MEMBRANE: upstream moved the workbench imports and the service registrations into
// workbench.web.main.ts. This file imports that module first, so these registrations
// come later in the singleton registry and replace the upstream services.
import { InstantiationType, registerSingleton } from '../platform/instantiation/common/extensions.js';
import { IContextMenuService } from '../platform/contextview/browser/contextView.js';
import { MembraneContextMenuService } from './contrib/membrane/browser/membraneContextMenuService.js';
import { IHoverService } from '../platform/hover/browser/hover.js';
import { MembraneHoverService } from './contrib/membrane/browser/membraneHoverService.js';
import { IQuickInputService } from '../platform/quickinput/common/quickInput.js';
import { MembraneQuickInputService } from './contrib/membrane/browser/membraneQuickInputService.js';
import { IActionWidgetService } from '../platform/actionWidget/browser/actionWidget.js';
import { MembraneActionWidgetService } from './contrib/membrane/browser/membraneActionWidgetService.js';

// MEMBRANE Editor Metrics
import './contrib/membrane/browser/membraneEditorMetrics.contribution.js';

// MEMBRANE Editor Decorations (view zones + highlights)
import './contrib/membrane/browser/membraneEditorDecorations.contribution.js';
// MEMBRANE: an editor part for each program tile of gaze.
import './contrib/membrane/browser/membraneEditorSurfaces.contribution.js';

registerSingleton(IContextMenuService, MembraneContextMenuService, InstantiationType.Delayed);
registerSingleton(IHoverService, MembraneHoverService, InstantiationType.Delayed);
registerSingleton(IQuickInputService, MembraneQuickInputService, InstantiationType.Delayed);
registerSingleton(IActionWidgetService, MembraneActionWidgetService, InstantiationType.Delayed);

export {

	// Factory
	create,

	// Basic Types
	URI,
	Event,
	Emitter,
	Disposable,
	GroupOrientation,
	LogLevel,
	RemoteAuthorityResolverError,
	RemoteAuthorityResolverErrorCode,

	// Facade API
	env,
	window,
	workspace,
	commands,
	logger,
	Menu
};
