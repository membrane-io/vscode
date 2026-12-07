/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { create } from '../../../workbench/workbench.web.main.internal.js';
import { URI } from '../../../base/common/uri.js';
import {
	IWorkbenchConstructionOptions,
	IWorkspace,
	// IWorkspaceProvider,
} from '../../../workbench/browser/web.api.js';
import { SecretStorageProvider } from '../workbench/membrane.js';
declare const window: Window & {
	product?: Writeable<IWorkbenchConstructionOptions>;
	SENTRY_REPORT_ISSUE?: (params: {
		source?: string;
		message?: string;
		context?: unknown;
	}) => void;
	vscodeTargetContainer?: HTMLElement | null;
	completeInitialization?: () => void;
	SENTRY_CAPTURE_EXCEPTION?: (error: Error) => void;
	extensionToGazePort?: MessagePort;
};
import { mainWindow } from '../../../base/browser/window.js';

type Writeable<T> = { -readonly [P in keyof T]: T[P] };


(async function () {
	// This script running at all means the page scripts were not blocked or rewritten.
	// eslint-disable-next-line eslint-js/no-restricted-syntax
	mainWindow.document.getElementById('vscode-startup-fallback')?.remove();

	// create workbench
	let config: Writeable<IWorkbenchConstructionOptions>;

	if (window.product) {
		config = window.product;
	} else {
		const result = await fetch('/product.json');
		config = await result.json();
	}

	// Forward the MessagePort to the extension so it can directly talk to gaze
	if (window.extensionToGazePort) {
		config.messagePorts = new Map<string, MessagePort>([
			['membrane.membrane', window.extensionToGazePort],
		]);
		delete window.extensionToGazePort;
	}

	const isHttps = window.location.protocol === 'https:';
	const isDev = window.location.hostname === 'localhost';
	const extensionUrl = {
		authority: window.location.host,
		scheme: isHttps ? 'https' : 'http',
		path: isDev ? '/membrane-dev' : '/membrane',
	};

	config.additionalBuiltinExtensions = [URI.revive(extensionUrl)];

	config.workspaceProvider = {
		workspace: { workspaceUri: URI.parse('memfs:/membrane.code-workspace') },
		payload: {
			skipReleaseNotes: 'true',
			skipWelcome: 'true',
		},
		trusted: true,
		open: async (
			_workspace: IWorkspace,
			_options?: { reuse?: boolean; payload?: object },
		) => {
			return true;
		},
	};

	config.secretStorageProvider = SecretStorageProvider.getInstance();

	config.commands = [
		{ id: 'membrane.refreshPage', handler: () => window.location.reload() },
		{
			id: 'membrane.completeInitialization',
			handler: () => window.completeInitialization?.(),
		},
		{
			id: 'membrane.advanceTour', handler: (...args: unknown[]) => {
				const cmdArgs = args[0] as { trigger: string };
				window.dispatchEvent(new Event(`tour:${cmdArgs.trigger}`));
			}
		},
		{
			id: 'membrane.reportError',
			handler: (...args: unknown[]) => {
				const cmdArgs = args[0] as { error: { message: string; stack?: string } };
				const error = new Error(cmdArgs.error.message);
				error.stack = cmdArgs.error.stack;
				window.SENTRY_CAPTURE_EXCEPTION?.(error);
			},
		},
		{
			id: 'membrane.reportIssue',
			handler: (...args: unknown[]) => {
				const cmdArgs = args[0] as { source?: string; message?: string; context?: unknown };
				window.SENTRY_REPORT_ISSUE?.({
					source: cmdArgs.source,
					message: cmdArgs.message,
					context: cmdArgs.context,
				});
			},
		},
		{
			id: 'membrane.extensionToGaze',
			handler: (response) => {
				window.dispatchEvent(
					new CustomEvent('extensionToGaze', {
						detail: response,
					}),
				);
				return true;
			},
		},
		{
			id: 'membrane.getLaunchParams',
			handler: () => {
				// eslint-disable-next-line eslint-js/no-restricted-syntax
				const meta = mainWindow.document.querySelector(
					'meta[name="membrane-launch-params"]',
				) as HTMLMetaElement;
				return meta?.content ?? '';
			},
		},
	];

	(config as Writeable<IWorkbenchConstructionOptions> & { homeIndicator?: { href: string; icon: string; title: string } }).homeIndicator = {
		href: window.location.origin,
		icon: 'home',
		title: 'Membrane Home',
	};

	// MEMBRANE: Configure workbench settings
	config.defaultLayout = {
		...config.defaultLayout,
		views: [
			...(config.defaultLayout?.views || []),
		],
		layout: {
			...(config.defaultLayout?.layout || {}),
		},
	};

	// MEMBRANE: Configure editor settings
	config.configurationDefaults = {
		...config.configurationDefaults,
		'window.commandCenter': false, // Hide command center
		'editor.scrollbar.verticalScrollbarSize': 6,
		'editor.scrollbar.horizontalScrollbarSize': 6,
		'vim.useSystemClipboard': true,
		// Membrane has its own agent. This setting hides the chat, the Copilot setup and the other AI entry points.
		'chat.disableAIFeatures': true,
		// Do not show the VS Code onboarding tours and tips.
		'onboarding.enabled': false,
		// A double-click next to a bracket or a quote selects a word, not the content of the block.
		'editor.doubleClickSelectsBlock': false,
		// High print width so Prettier does not wrap JSX or TSX lines.
		'[javascriptreact]': {
			'prettier.printWidth': 10000,
		},
		'[typescriptreact]': {
			'prettier.printWidth': 10000,
		},
	};


	// eslint-disable-next-line eslint-js/no-restricted-syntax
	const domElement = window.vscodeTargetContainer || document.body;
	create(domElement, config);
})();
