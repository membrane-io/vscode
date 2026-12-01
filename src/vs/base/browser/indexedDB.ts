/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { toErrorMessage } from '../common/errorMessage.js';
import { ErrorNoTelemetry, getErrorMessage } from '../common/errors.js';
import { mark } from '../common/performance.js';
// eslint-disable-next-line local/code-import-patterns
import { membraneApi } from '../../code/browser/workbench/membrane.js';

class MissingStoresError extends Error {
	constructor(readonly db: IDBDatabase) {
		super('Missing stores');
	}
}

export class DBClosedError extends Error {
	readonly code = 'DBClosed';
	constructor(dbName: string) {
		super(`IndexedDB database '${dbName}' is closed.`);
	}
}

const userSettingsResource = '/User/settings.json';

export class IndexedDB {

	static async create(name: string, version: number | undefined, stores: string[]): Promise<IndexedDB> {
		const database = await IndexedDB.openDatabase(name, version, stores);
		return new IndexedDB(database, name, version, stores);
	}

	private static async openDatabase(name: string, version: number | undefined, stores: string[]): Promise<IDBDatabase> {
		mark(`code/willOpenDatabase/${name}`);
		try {
			return await IndexedDB.doOpenDatabase(name, version, stores);
		} catch (err) {
			if (err instanceof MissingStoresError) {
				console.info(`Attempting to recreate the IndexedDB once.`, name);

				try {
					// Try to delete the db
					await IndexedDB.deleteDatabase(err.db);
				} catch (error) {
					console.error(`Error while deleting the IndexedDB`, getErrorMessage(error));
					throw error;
				}

				return await IndexedDB.doOpenDatabase(name, version, stores);
			}

			throw err;
		} finally {
			mark(`code/didOpenDatabase/${name}`);
		}
	}

	private static doOpenDatabase(name: string, version: number | undefined, stores: string[]): Promise<IDBDatabase> {
		return new Promise((c, e) => {
			const request = indexedDB.open(name, version);
			request.onerror = () => e(request.error);
			request.onsuccess = () => {
				const db = request.result;
				for (const store of stores) {
					if (!db.objectStoreNames.contains(store)) {
						console.error(`Error while opening IndexedDB. Could not find '${store}'' object store`);
						e(new MissingStoresError(db));
						return;
					}
				}
				c(db);
			};
			request.onupgradeneeded = () => {
				const db = request.result;
				for (const store of stores) {
					if (!db.objectStoreNames.contains(store)) {
						db.createObjectStore(store);
					}
				}
			};

			request.onblocked = () => {
				console.error('IndexedDB is blocked. Please close other Membrane tabs.');
			};
		});
	}

	private static deleteDatabase(database: IDBDatabase): Promise<void> {
		return new Promise((c, e) => {
			// Close any opened connections
			database.close();

			// Delete the db
			const deleteRequest = indexedDB.deleteDatabase(database.name);
			deleteRequest.onerror = (err) => e(deleteRequest.error);
			deleteRequest.onsuccess = () => c();
		});
	}

	private database: IDBDatabase | null = null;
	private reopening: Promise<IDBDatabase> | undefined;
	private readonly pendingTransactions: IDBTransaction[] = [];

	constructor(database: IDBDatabase, private readonly name: string, private readonly version: number | undefined, private readonly stores: string[]) {
		this.database = database;
	}

	hasPendingTransactions(): boolean {
		return this.pendingTransactions.length > 0;
	}

	close(): void {
		if (this.pendingTransactions.length) {
			this.pendingTransactions.splice(0, this.pendingTransactions.length).forEach(transaction => transaction.abort());
		}
		this.database?.close();
		this.database = null;
	}

	// MEMBRANE
	// The browser can close the connection by itself, for example when it clears the site data. Then `transaction`
	// throws an InvalidStateError ("The database connection is closing"). This function opens a new connection one
	// time and starts the transaction on it. After `close()`, it throws a DBClosedError.
	private async transaction(store: string, transactionMode: IDBTransactionMode): Promise<IDBTransaction> {
		if (!this.database) {
			throw new DBClosedError(this.name);
		}
		try {
			return this.database.transaction(store, transactionMode);
		} catch (error) {
			if (!(error instanceof DOMException && error.name === 'InvalidStateError')) {
				throw error;
			}
			console.warn(`The browser closed the IndexedDB connection '${this.name}'. Opening a new connection.`);
			this.reopening ??= IndexedDB.openDatabase(this.name, this.version, this.stores).finally(() => this.reopening = undefined);
			const database = await this.reopening;
			if (!this.database) {
				database.close();
				throw new DBClosedError(this.name);
			}
			this.database = database;
			return database.transaction(store, transactionMode);
		}
	}

	runInTransaction<T>(store: string, transactionMode: IDBTransactionMode, dbRequestFn: (store: IDBObjectStore) => IDBRequest<T>[]): Promise<T[]>;
	runInTransaction<T>(store: string, transactionMode: IDBTransactionMode, dbRequestFn: (store: IDBObjectStore) => IDBRequest<T>): Promise<T>;
	async runInTransaction<T>(store: string, transactionMode: IDBTransactionMode, dbRequestFn: (store: IDBObjectStore) => IDBRequest<T> | IDBRequest<T>[]): Promise<T | T[]> {
		const transaction = await this.transaction(store, transactionMode);
		this.pendingTransactions.push(transaction);
		// MEMBRANE
		// Proxy to save indexeddb reqs
		const requests: Array<{ prop: string; key: string; value?: unknown; request: IDBRequest }> = [];
		const storeProxy = new Proxy(transaction.objectStore(store), {
			get(target: IDBObjectStore, prop: string): unknown {
				return (...args: unknown[]) => {
					const result = (target[prop as keyof IDBObjectStore] as Function).apply(target, args);
					requests.push({
						prop,
						key: (prop === 'get' ? args[0] : args[1]) as string,
						value: prop === 'put' ? args[0] : undefined,
						request: result
					});
					return result;
				};
			},
		});

		const dbOperations: IDBRequest<T> | IDBRequest<T>[] = dbRequestFn(storeProxy);
		return new Promise<T | T[]>((resolve, reject) => {
			transaction.oncomplete = async () => {
				try {

					const membraneRequests = requests.filter(req => isMembraneKey(req.key));
					const res = await handleMembraneRequests(membraneRequests);
					const getResult = (r: IDBRequest) => {
						// find the req
						const req = requests.find(req => req.request === r);
						if (!req) {
							return r.result;
						}

						// Membrane keys
						if (isMembraneKey(req.key)) {
							return res.find(mr => mr.key === req.key)?.value;
						}

						const isGetAllKeys = req.prop === 'getAllKeys';
						const isUserDataStore =
							r.source instanceof IDBObjectStore &&
							r.source.name === 'vscode-userdata-store';

						if (isGetAllKeys && isUserDataStore) {
							const result = Array.isArray(r.result) ? r.result : [];
							return result.includes(userSettingsResource) ? result : [...result, userSettingsResource];
						}

						return r.result;
					};

					resolve(Array.isArray(dbOperations) ? dbOperations.map(getResult) : getResult(dbOperations));
				} catch (error) {
					console.error('Error in transaction oncomplete:', error);
					reject(error);
				}
			};
			transaction.onerror = () => reject(transaction.error ? ErrorNoTelemetry.fromError(transaction.error) : new ErrorNoTelemetry('unknown error'));
			transaction.onabort = () => reject(transaction.error ? ErrorNoTelemetry.fromError(transaction.error) : new ErrorNoTelemetry('unknown error'));
		}).finally(() => this.pendingTransactions.splice(this.pendingTransactions.indexOf(transaction), 1));
	}

	/**
	 * Atomically stores `newValue` when the current valid value strictly equals `expectedValue`.
	 * Values rejected by `isValid` are treated as `undefined`; transaction failures reject without committing.
	 */
	async compareAndSwap<T>(
		store: string,
		key: IDBValidKey,
		expectedValue: T | undefined,
		newValue: T,
		isValid: (value: unknown) => value is T,
	): Promise<{ readonly swapped: boolean; readonly currentValue: T | undefined }> {
		if (!this.database) {
			throw new DBClosedError(this.name);
		}

		const transaction = this.database.transaction(store, 'readwrite');
		this.pendingTransactions.push(transaction);
		return new Promise<{ readonly swapped: boolean; readonly currentValue: T | undefined }>((resolve, reject) => {
			let currentValue: T | undefined;
			let swapped = false;

			transaction.oncomplete = () => resolve({
				swapped,
				currentValue: swapped ? newValue : currentValue,
			});
			transaction.onerror = () => reject(transaction.error ? ErrorNoTelemetry.fromError(transaction.error) : new ErrorNoTelemetry('unknown error'));
			transaction.onabort = () => reject(transaction.error ? ErrorNoTelemetry.fromError(transaction.error) : new ErrorNoTelemetry('unknown error'));

			const objectStore = transaction.objectStore(store);
			const request = objectStore.get(key);
			request.onsuccess = () => {
				currentValue = isValid(request.result) ? request.result : undefined;
				if (currentValue === expectedValue) {
					swapped = true;
					objectStore.put(newValue, key);
				}
			};
		}).finally(() => this.pendingTransactions.splice(this.pendingTransactions.indexOf(transaction), 1));
	}

	async getKeyValues<V>(store: string, isValid: (value: unknown) => value is V): Promise<Map<string, V>> {
		const transaction = await this.transaction(store, 'readonly');
		this.pendingTransactions.push(transaction);
		return new Promise<Map<string, V>>(resolve => {
			const items = new Map<string, V>();

			const objectStore = transaction.objectStore(store);

			// Open a IndexedDB Cursor to iterate over key/values
			const cursor = objectStore.openCursor();
			if (!cursor) {
				return resolve(items); // this means the `ItemTable` was empty
			}

			// Iterate over rows of `ItemTable` until the end
			cursor.onsuccess = () => {
				if (cursor.result) {

					// Keep cursor key/value in our map
					if (isValid(cursor.result.value)) {
						items.set(cursor.result.key.toString(), cursor.result.value);
					}

					// Advance cursor to next row
					cursor.result.continue();
				} else {
					resolve(items); // reached end of table
				}
			};

			// Error handlers
			const onError = (error: Error | null) => {
				console.error(`IndexedDB getKeyValues(): ${toErrorMessage(error, true)}`);

				resolve(items);
			};
			cursor.onerror = () => onError(cursor.error);
			transaction.onerror = () => onError(transaction.error);
		}).finally(() => this.pendingTransactions.splice(this.pendingTransactions.indexOf(transaction), 1));
	}
}


function isMembraneKey(key: unknown): boolean {
	const MEMBRANE_KEYS = [
		'/User/settings.json',
		'/User/keybindings.json'
	];
	return typeof key === 'string' && MEMBRANE_KEYS.includes(key);
}

async function handleMembraneRequests(requests: Array<{ prop: string; key: string; value?: unknown }>): Promise<Array<{ key: string; value: unknown }>> {
	const handleGet = async (key: string) => {
		try {
			const res = await membraneApi('GET', `/settings?keys=${key}`);
			const value = res.status === 404 ? undefined : (await res.json())[key];
			return { key, value };
		} catch (error) {
			console.log(`Error fetching data for key ${key}:`, error);
			return { key, value: undefined };
		}
	};

	const handlePut = async (key: string, value: unknown) => {
		try {
			const stringValue = value instanceof Uint8Array
				? new TextDecoder().decode(value)
				: value;
			await membraneApi('POST', '/settings', JSON.stringify({ key, value: stringValue }));
			return { key, value: true };
		} catch (error) {
			console.log(`Error putting data for key ${key}:`, error);
			return { key, value: undefined };
		}
	};

	return Promise.all(requests.map(({ prop, key, value }) =>
		prop === 'get' ? handleGet(key) : handlePut(key, value)
	));
}
