/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { gulp, rename, filter, jsonEditor } from './lib/gulp/facade.ts';
import * as path from 'path';
import { merge } from './lib/streams.ts';
import * as util from './lib/util.ts';
import * as task from './lib/gulp/task.ts';
import { writeISODate } from './lib/date.ts';
import product from '../product.json' with { type: 'json' };
import { getFlatProductionDependencies, toPackagedLayout } from './lib/dependencies.ts';
import vfs from 'vinyl-fs';
import packageJson from '../package.json' with { type: 'json' };
import { compileApiProposalNamesTask, copyCodiconsTask } from './lib/compilation.ts';
import * as extensions from './lib/extensions.ts';
import { runEsbuildBundle } from './lib/esbuild.ts';

const REPO_ROOT = path.dirname(import.meta.dirname);
const BUILD_ROOT = path.dirname(REPO_ROOT);
const WEB_FOLDER = path.join(REPO_ROOT, 'remote', 'web');

const quality = (product as { quality?: string }).quality;
const version = (quality && quality !== 'stable') ? `${packageJson.version}-${quality}` : packageJson.version;

const esbuildBundleVSCodeWebTask = task.define('esbuild-vscode-web', () => runEsbuildBundle('out-vscode-web', false, true, 'web'));
// MEMBRANE: serve the source maps from the same origin as vscode-web (see packageTask), not from the Microsoft CDN.
const esbuildBundleVSCodeWebMinTask = task.define('esbuild-vscode-web-min', () => runEsbuildBundle('out-vscode-web-min', true, true, 'web', '/sourcemaps/core'));

function packageTask(sourceFolderName: string, destinationFolderName: string) {
	const destination = path.join(BUILD_ROOT, destinationFolderName);

	return () => {
		// MEMBRANE: package the source maps in `out/sourcemaps` instead of discarding them, so that the
		// Vercel deployment serves them.
		const src = gulp.src(sourceFolderName + '/**', { base: '.' })
			.pipe(rename(function (filePath) { filePath.dirname = filePath.dirname!.replace(new RegExp('^' + sourceFolderName), 'out'); }))
			.pipe(filter(['**', '!**/*.map'], { dot: true }));

		const srcMaps = gulp.src(sourceFolderName + '/**/*.map', { base: '.' })
			.pipe(rename(function (filePath) { filePath.dirname = filePath.dirname!.replace(new RegExp('^' + sourceFolderName), 'out/sourcemaps/core'); }));

		const extensions = gulp.src('.build/web/extensions/**', { base: '.build/web', dot: true })
			.pipe(filter(['**', '!**/*.map'], { dot: true }));

		const extensionMaps = gulp.src('.build/web/extensions/**/*.map', { base: '.build/web', dot: true })
			.pipe(rename(function (filePath) { filePath.dirname = path.join('out', 'sourcemaps', filePath.dirname!); }));

		const sources = merge(src, srcMaps, extensions, extensionMaps);

		const name = product.nameShort;
		const packageJsonStream = gulp.src(['remote/web/package.json'], { base: 'remote/web' })
			.pipe(jsonEditor({ name, version, type: 'module' }));

		const license = gulp.src(['remote/LICENSE'], { base: 'remote', allowEmpty: true });

		// `remote/web` is a member of the `remote` workspace. The web build packages its production
		// dependencies flat, in its own `node_modules`.
		const deps = merge(...getFlatProductionDependencies(WEB_FOLDER).map(dependency => {
			const d = path.relative(REPO_ROOT, dependency.source);
			return gulp.src([`${d}/**`, `!${d}/node_modules/**`, `!${d}/**/{test,tests}/**`, `!${d}/.bin/**`], { base: path.relative(REPO_ROOT, dependency.base), dot: true })
				.pipe(toPackagedLayout([dependency]));
		}))
			.pipe(filter(['**', '!**/package-lock.json']))
			.pipe(util.cleanNodeModules(path.join(import.meta.dirname, '.webignore')));

		const favicon = gulp.src('resources/server/favicon.ico', { base: 'resources/server' });
		const manifest = gulp.src('resources/server/manifest.json', { base: 'resources/server' });
		const pwaicons = merge(
			gulp.src('resources/server/code-192.png', { base: 'resources/server' }),
			gulp.src('resources/server/code-512.png', { base: 'resources/server' })
		);

		const all = merge(
			packageJsonStream,
			license,
			sources,
			deps,
			favicon,
			manifest,
			pwaicons
		);

		const result = all
			.pipe(util.skipDirectories())
			.pipe(util.fixWin32DirectoryPermissions());

		return result.pipe(vfs.dest(destination));
	};
}

const compileWebExtensionsBuildTask = task.define('compile-web-extensions-build', task.series(
	task.define('clean-web-extensions-build', util.rimraf('.build/web/extensions')),
	task.define('bundle-web-extensions-build', () => extensions.packageAllLocalExtensionsStream(true).pipe(gulp.dest('.build/web'))),
	task.define('bundle-marketplace-web-extensions-build', () => extensions.packageMarketplaceExtensionsStream(true).pipe(gulp.dest('.build/web'))),
	task.define('bundle-web-extension-media-build', () => extensions.buildExtensionMedia(false, '.build/web/extensions')),
));
task.task(compileWebExtensionsBuildTask);

const dashed = (str: string) => (str ? `-${str}` : ``);

['', 'min'].forEach(minified => {
	const sourceFolderName = `out-vscode-web${dashed(minified)}`;
	const destinationFolderName = `vscode-web`;

	const vscodeWebTaskCI = task.define(`vscode-web${dashed(minified)}-ci`, task.series(
		copyCodiconsTask,
		compileWebExtensionsBuildTask,
		minified ? esbuildBundleVSCodeWebMinTask : esbuildBundleVSCodeWebTask,
		util.rimraf(path.join(BUILD_ROOT, destinationFolderName)),
		packageTask(sourceFolderName, destinationFolderName)
	));
	task.task(vscodeWebTaskCI);

	const vscodeWebTask = task.define(`vscode-web${dashed(minified)}`, task.series(
		compileApiProposalNamesTask,
		writeISODate('out-build'),
		vscodeWebTaskCI
	));
	task.task(vscodeWebTask);
});
