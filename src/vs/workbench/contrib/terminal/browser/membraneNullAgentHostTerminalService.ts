/*---------------------------------------------------------------------------------------------
 *  Copyright (c) Microsoft Corporation. All rights reserved.
 *  Licensed under the MIT License. See License.txt in the project root for license information.
 *--------------------------------------------------------------------------------------------*/

import { Disposable, IDisposable } from '../../../../base/common/lifecycle.js';
import { constObservable, IObservable } from '../../../../base/common/observable.js';
import { URI } from '../../../../base/common/uri.js';
import { localize } from '../../../../nls.js';
import { IAgentConnection } from '../../../../platform/agentHost/common/agentService.js';
import { ITerminalInstance } from './terminal.js';
import { IAgentHostEntry, IAgentHostTerminalCreateOptions, IAgentHostTerminalProfileInfo, IAgentHostTerminalService } from './agentHostTerminalService.js';

/**
 * Membrane implementation of {@link IAgentHostTerminalService}.
 *
 * Membrane does not use the agent host of Copilot, and the terminal contribution of the fork does not
 * register the upstream service. The agent host contributions of the chat still inject the service, so this
 * implementation owns no terminals: a reconnection recovers nothing, and a create or a revive is rejected.
 * It follows `MobileNullAgentHostTerminalService` of the phone bundle.
 */
export class MembraneNullAgentHostTerminalService extends Disposable implements IAgentHostTerminalService {

	declare readonly _serviceBrand: undefined;

	readonly profiles: IObservable<readonly IAgentHostTerminalProfileInfo[]> = constObservable([]);

	getProfileForConnection(_address: string): IAgentHostTerminalProfileInfo | undefined {
		return undefined;
	}

	registerEntry(_entry: IAgentHostEntry): IDisposable {
		return Disposable.None;
	}

	createTerminal(_connection: IAgentConnection, _options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance> {
		return Promise.reject(new Error(localize('membrane.agentHostTerminalUnavailable', "Agent host terminals are not available.")));
	}

	createTerminalForEntry(_address: string, _options?: IAgentHostTerminalCreateOptions): Promise<ITerminalInstance | undefined> {
		return Promise.resolve(undefined);
	}

	reconnectTerminals(_newConnection: IAgentConnection, _oldClientId: string): Promise<{ recovered: number; total: number }> {
		return Promise.resolve({ recovered: 0, total: 0 });
	}

	reviveTerminal(_connection: IAgentConnection, _terminalUri: URI, _terminalToolSessionId: string): Promise<ITerminalInstance> {
		return Promise.reject(new Error(localize('membrane.agentHostTerminalUnavailable', "Agent host terminals are not available.")));
	}

	attachOutputTerminal(_connection: IAgentConnection, _terminalUri: URI, _terminalToolSessionId: string): IDisposable {
		return Disposable.None;
	}

	setDefaultCwd(_cwd: URI | undefined): void { }

	getAgentHostAddress(_instance: ITerminalInstance): string | undefined {
		return undefined;
	}

	isCommandExecuting(_instance: ITerminalInstance): boolean | undefined {
		return undefined;
	}

	markCommandPending(_instance: ITerminalInstance): void { }

	getCwd(_instance: ITerminalInstance): { readonly initial: string; readonly current: string } | undefined {
		return undefined;
	}
}
