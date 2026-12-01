/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/
import * as fs from 'node:fs';
import * as path from 'node:path';
import type esbuild from 'esbuild';
import { run } from '../esbuild-extension-common.mts';

const srcDir = path.join(import.meta.dirname, 'src');
const outDir = path.join(import.meta.dirname, 'dist', 'browser');

const languages = [
	'zh-tw',
	'cs',
	'de',
	'es',
	'fr',
	'it',
	'ja',
	'ko',
	'pl',
	'pt-br',
	'ru',
	'tr',
	'zh-cn',
];

/**
 * Copy TypeScript lib files (.d.ts, typesMap.json, and language packs) to the output directory.
 */
async function copyTypescriptLibFiles(outDir: string): Promise<void> {
	try {
		const typescriptLibDir = path.join(import.meta.dirname, '..', 'node_modules', 'typescript', 'lib');
		const destDir = path.join(outDir, 'typescript');

		await fs.promises.mkdir(destDir, { recursive: true });

		// Copy .d.ts files
		const libFiles = await fs.promises.readdir(typescriptLibDir);
		for (const file of libFiles) {
			if (file.endsWith('.d.ts')) {
				await fs.promises.copyFile(path.join(typescriptLibDir, file), path.join(destDir, file));
			}
		}

		// Copy typesMap.json
		await fs.promises.copyFile(path.join(typescriptLibDir, 'typesMap.json'), path.join(destDir, 'typesMap.json'));

		// Copy language packs
		for (const lang of languages) {
			const langSrcDir = path.join(typescriptLibDir, lang);
			const langDestDir = path.join(destDir, lang);
			try {
				await fs.promises.mkdir(langDestDir, { recursive: true });
				const langFiles = await fs.promises.readdir(langSrcDir);
				for (const file of langFiles) {
					const srcPath = path.join(langSrcDir, file);
					const destPath = path.join(langDestDir, file);
					const stat = await fs.promises.stat(srcPath);
					if (stat.isFile()) {
						await fs.promises.copyFile(srcPath, destPath);
					}
				}
			} catch {
				// Skip if language directory doesn't exist
			}
		}
	} catch (error) {
		console.error('Error copying TypeScript lib files:', error);
		throw error;
	}
}


/**
 * MEMBRANE: the Membrane ts-plugin is bundled into tsserver.web.js (see web/src/serverHost.ts).
 * ts-plugin/src/membraneLib.ts requires the Membrane `.d.ts` typings, and this plugin loads each
 * one as a string. ts-plugin/build.js uses the same plugin.
 */
const membraneDtsPlugin: esbuild.Plugin = {
	name: 'membrane-load-dts',
	setup(build) {
		build.onResolve({ filter: /\.d\.ts$/ }, args => ({
			path: path.resolve(args.resolveDir, args.path),
			namespace: 'membrane-load-dts',
		}));
		build.onLoad({ filter: /.*/, namespace: 'membrane-load-dts' }, async args => ({
			contents: await fs.promises.readFile(args.path, 'utf8'),
			loader: 'text',
		}));
	},
};

await Promise.all([
	// Build the browser extension entry point
	run({
		platform: 'browser',
		entryPoints: {
			'extension': path.join(srcDir, 'extension.browser.ts'),
		},
		srcDir,
		outdir: outDir,
		additionalOptions: {
			loader: { '.wasm': 'dataurl' },
			tsconfig: path.join(import.meta.dirname, 'tsconfig.browser.json'),
		},
	}, process.argv, copyTypescriptLibFiles),

	// Build the web tsserver worker
	run({
		platform: 'browser',
		entryPoints: {
			'typescript/tsserver.web': path.join(import.meta.dirname, 'web', 'src', 'webServer.ts'),
		},
		srcDir: path.join(import.meta.dirname, 'web', 'src'),
		outdir: outDir,
		additionalOptions: {
			tsconfig: path.join(import.meta.dirname, 'web', 'tsconfig.json'),
			external: ['perf_hooks'],
			loader: { '.wasm': 'dataurl' },
			// MEMBRANE: ts-plugin is outside of this repository. esbuild resolves its browser polyfills
			// (`events` for async-sema, `util`) from the node_modules folders of vscode.
			plugins: [membraneDtsPlugin],
			nodePaths: [
				path.join(import.meta.dirname, '..', 'node_modules'),
				path.join(import.meta.dirname, '..', '..', 'node_modules'),
			],
		},
	}, process.argv),
]);
