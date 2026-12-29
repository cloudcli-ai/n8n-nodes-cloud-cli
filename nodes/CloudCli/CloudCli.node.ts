import type {
	IExecuteFunctions,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodeListSearchResult,
	INodeType,
	INodeTypeDescription,
	IDataObject,
} from 'n8n-workflow';
import { NodeConnectionTypes, NodeOperationError, sleep } from 'n8n-workflow';

const SESSION_POLL_SECONDS = 5;
const PAGE_SIZE = 100;

/**
 * The body of a failed API answer, wherever this n8n version keeps it. A call
 * made without JSON parsing (the execute stream) has it as text.
 */
function apiErrorBody(error: {
	context?: { data?: unknown };
	response?: { body?: unknown; data?: unknown };
}): unknown {
	const body = error?.context?.data ?? error?.response?.body ?? error?.response?.data;
	if (typeof body === 'string') {
		try {
			return JSON.parse(body);
		} catch {
			return body;
		}
	}
	return body;
}

/** The reason the API gave for refusing a call, or '' when it gave none. */
function apiErrorReason(body: unknown): string {
	if (typeof body === 'string') {
		const text = body.trim();
		return text && text.length <= 500 && !text.startsWith('<') ? text : '';
	}
	if (!body || typeof body !== 'object') return '';
	const { error, message } = body as { error?: unknown; message?: unknown };
	if (typeof error === 'string' && error.trim()) return error.trim();
	if (error && typeof error === 'object') {
		const nested = (error as { message?: unknown }).message;
		if (typeof nested === 'string' && nested.trim()) return nested.trim();
	}
	if (typeof message === 'string' && message.trim()) return message.trim();
	return '';
}

/**
 * The models one agent offers in one environment, for a model dropdown.
 * Without an environment the API answers with its built-in list.
 */
async function listProviderModels(
	this: ILoadOptionsFunctions,
	baseUrl: string,
	environmentId: string,
	provider: string,
	filter?: string,
): Promise<INodeListSearchResult> {
	const response = await this.helpers.httpRequestWithAuthentication.call(this, 'cloudCliApi', {
		method: 'GET',
		url: `${baseUrl}/agent/models`,
		qs: environmentId ? { environmentId } : {},
		json: true,
	});

	const models = ((response as IDataObject)[provider] as IDataObject) || {};
	const options = (models.OPTIONS || []) as IDataObject[];
	const defaultModel = models.DEFAULT as string | undefined;
	const filterLower = (filter || '').toLowerCase();

	const results = options
		.filter((option) => {
			if (!filterLower) return true;
			const label = (option.label as string) || '';
			const value = (option.value as string) || '';
			return label.toLowerCase().includes(filterLower) || value.toLowerCase().includes(filterLower);
		})
		.map((option) => ({
			name: option.value === defaultModel ? `${option.label} (default)` : (option.label as string),
			value: option.value as string,
		}));

	return { results };
}

export class CloudCli implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'CloudCLI',
		name: 'cloudCli',
		icon: 'file:logo.svg',
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Manage CloudCLI development environments and run AI agents',
		defaults: {
			name: 'CloudCLI',
		},
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		usableAsTool: true,
		documentationUrl: 'https://developer.cloudcli.ai',
		credentials: [
			{
				name: 'cloudCliApi',
				required: true,
			},
		],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{
						name: 'Environment',
						value: 'environment',
					},
					{
						name: 'Agent',
						value: 'agent',
					},
					{
						name: 'Agent Session',
						value: 'agentSession',
					},
				],
				default: 'environment',
			},
			// Environment Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['environment'],
					},
				},
				options: [
					{
						name: 'Create',
						value: 'create',
						description: 'Create a new development environment',
						action: 'Create an environment',
					},
					{
						name: 'Delete',
						value: 'delete',
						description: 'Delete an environment (must be stopped first)',
						action: 'Delete an environment',
					},
					{
						name: 'Get',
						value: 'get',
						description: 'Get details of a specific environment',
						action: 'Get an environment',
					},
					{
						name: 'Get Many',
						value: 'list',
						description: 'Retrieve a list of environments',
						action: 'Get many environments',
					},
					{
						name: 'Start',
						value: 'start',
						description: 'Start a stopped environment',
						action: 'Start an environment',
					},
					{
						name: 'Stop',
						value: 'stop',
						description: 'Stop a running environment',
						action: 'Stop an environment',
					},
				],
				default: 'list',
			},
			// Agent Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['agent'],
					},
				},
				options: [
					{
						name: 'Execute',
						value: 'execute',
						description: 'Start a new agent session: send a message to Claude Code, Cursor, Codex or OpenCode and wait for the run to finish',
						action: 'Execute an agent',
					},
				],
				default: 'execute',
			},
			// Agent Session Operations
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: {
					show: {
						resource: ['agentSession'],
					},
				},
				options: [
					{
						name: 'Get',
						value: 'get',
						description: 'Get one agent session and whether it is running or idle',
						action: 'Get an agent session',
					},
					{
						name: 'Get Many',
						value: 'getMany',
						description: 'Retrieve the agent sessions of an environment, most recently active first',
						action: 'Get many agent sessions',
					},
					{
						name: 'Get Messages',
						value: 'getMessages',
						description: 'Read the messages of an agent session, optionally after waiting for the agent to finish',
						action: 'Get the messages of an agent session',
					},
					{
						name: 'Send Message',
						value: 'sendMessage',
						description: 'Send the next message to an existing agent session',
						action: 'Send a message to an agent session',
					},
				],
				default: 'getMany',
			},
			// Environment ID field (for get, delete, start, stop)
			{
				displayName: 'Environment',
				name: 'environmentId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['get', 'delete', 'start', 'stop'],
					},
				},
				description: 'The environment to operate on',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select an environment...',
						typeOptions: {
							searchListMethod: 'searchEnvironments',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '^[a-f0-9-]+$',
									errorMessage: 'Not a valid environment ID',
								},
							},
						],
					},
				],
			},
			// List environments - optional status filter
			{
				displayName: 'Status Filter',
				name: 'status',
				type: 'options',
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['list'],
					},
				},
				options: [
					{
						name: 'All',
						value: '',
					},
					{
						name: 'Error',
						value: 'error',
					},
					{
						name: 'Running',
						value: 'running',
					},
					{
						name: 'Starting',
						value: 'starting',
					},
					{
						name: 'Stopped',
						value: 'stopped',
					},
					{
						name: 'Stopping',
						value: 'stopping',
					},
				],
				default: '',
				description: 'Filter environments by status',
			},
			// Create environment fields
			{
				displayName: 'Name',
				name: 'name',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['create'],
					},
				},
				default: '',
				placeholder: 'e.g. My Backend API',
				description: 'Name for the environment (1-50 characters)',
			},
			{
				displayName: 'Subdomain',
				name: 'subdomain',
				type: 'string',
				required: true,
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['create'],
					},
				},
				default: '',
				placeholder: 'e.g. mybackend-abc123',
				description: 'Subdomain for the environment (3-30 characters, lowercase alphanumeric and hyphens)',
			},
			{
				displayName: 'GitHub URL',
				name: 'githubUrl',
				type: 'string',
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['create'],
					},
				},
				default: '',
				placeholder: 'e.g. https://github.com/username/repo',
				description: 'Optional GitHub repository URL to clone',
			},
			{
				displayName: 'GitHub Token',
				name: 'githubToken',
				type: 'string',
				typeOptions: {
					password: true,
				},
				displayOptions: {
					show: {
						resource: ['environment'],
						operation: ['create'],
					},
				},
				default: '',
				description: 'GitHub personal access token for private repositories',
			},
			// Agent Execute fields
			{
				displayName: 'Environment',
				name: 'agentEnvironmentId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				displayOptions: {
					show: {
						resource: ['agent'],
						operation: ['execute'],
					},
				},
				description: 'The running environment to execute the agent on',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select an environment...',
						typeOptions: {
							searchListMethod: 'searchEnvironments',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '^[a-f0-9-]+$',
									errorMessage: 'Not a valid environment ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Message',
				name: 'message',
				type: 'string',
				typeOptions: {
					rows: 4,
				},
				required: true,
				displayOptions: {
					show: {
						resource: ['agent'],
						operation: ['execute'],
					},
				},
				default: '',
				placeholder: 'e.g. Add user authentication with JWT',
				description: 'Task description for the AI agent',
			},
			{
				displayName: 'Provider',
				name: 'provider',
				type: 'options',
				displayOptions: {
					show: {
						resource: ['agent'],
						operation: ['execute'],
					},
				},
				options: [
					{
						name: 'Claude Code',
						value: 'claude',
					},
					{
						name: 'Codex',
						value: 'codex',
					},
					{
						name: 'Cursor',
						value: 'cursor',
					},
					{
						name: 'OpenCode',
						value: 'opencode',
					},
				],
				default: 'claude',
				description: 'AI coding agent to use',
			},
			{
				displayName: 'Additional Options',
				name: 'additionalOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['agent'],
						operation: ['execute'],
					},
				},
				options: [
					{
						displayName: 'Create Branch',
						name: 'createBranch',
						type: 'boolean',
						default: false,
						description: 'Whether to create a git branch for the changes',
					},
					{
						displayName: 'Create Pull Request',
						name: 'createPR',
						type: 'boolean',
						default: false,
						description: 'Whether to create a pull request after completion',
					},
					{
						displayName: 'Effort',
						name: 'effort',
						type: 'options',
						options: [
							{ name: 'Default', value: '' },
							{ name: 'High', value: 'high' },
							{ name: 'Low', value: 'low' },
							{ name: 'Max', value: 'max' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'Ultra', value: 'ultra' },
							{ name: 'XHigh', value: 'xhigh' },
						],
						default: '',
						description: 'How much effort the model puts into the task. Which levels a model accepts depends on the model.',
					},
					{
						displayName: 'GitHub Token',
						name: 'githubToken',
						type: 'string',
						typeOptions: {
							password: true,
						},
						default: '',
						description: 'GitHub token for private repos or PR creation',
					},
					{
						displayName: 'Model',
						name: 'model',
						type: 'resourceLocator',
						default: { mode: 'list', value: '' },
						description: 'Model the agent runs on. Leave empty to use the default model of the agent in this environment.',
						modes: [
							{
								displayName: 'From List',
								name: 'list',
								type: 'list',
								placeholder: 'Select a model...',
								typeOptions: {
									searchListMethod: 'searchModels',
									searchable: true,
								},
							},
							{
								displayName: 'By ID',
								name: 'id',
								type: 'string',
								placeholder: 'e.g. sonnet',
							},
						],
					},
					{
						displayName: 'Project Name (Path)',
						name: 'projectName',
						type: 'resourceLocator',
						default: { mode: 'list', value: '' },
						description: 'Name of the project inside /workspace/ directory. This is usually the environment name without spaces. Leave empty to auto-select from environment.',
						modes: [
							{
								displayName: 'From List',
								name: 'list',
								type: 'list',
								placeholder: 'Select a project...',
								typeOptions: {
									searchListMethod: 'searchProjectName',
								},
							},
							{
								displayName: 'By Path',
								name: 'path',
								type: 'string',
								placeholder: 'e.g. MyProject',
								validation: [
									{
										type: 'regex',
										properties: {
											regex: '^[a-zA-Z0-9_-]+$',
											errorMessage: 'Project path must not contain spaces',
										},
									},
								],
							},
						],
					},
					{
						displayName: 'Return Format',
						name: 'returnFormat',
						type: 'options',
						options: [
							{
								name: 'Single Item with Events Array',
								value: 'single',
								description: 'Return all events in a single item as {"events": [...]}',
							},
							{
								name: 'Multiple Items (One Per Event)',
								value: 'multiple',
								description: 'Return each event as a separate item for easier filtering and processing',
							},
						],
						default: 'single',
						description: 'Choose how to return the streaming events in the workflow',
					},
					{
						displayName: 'Run in Workspace Root',
						name: 'runInWorkspaceRoot',
						type: 'boolean',
						default: false,
						description: 'Whether to run the agent in /workspace itself instead of a project folder. Use this for an environment created without a GitHub repository. When on, Project Name is ignored.',
					},
				],
			},
			// Agent Session fields
			{
				displayName: 'Environment',
				name: 'sessionEnvironmentId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				displayOptions: {
					show: {
						resource: ['agentSession'],
					},
				},
				description: 'The running environment the session belongs to',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select an environment...',
						typeOptions: {
							searchListMethod: 'searchEnvironments',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 550e8400-e29b-41d4-a716-446655440000',
						validation: [
							{
								type: 'regex',
								properties: {
									regex: '^[a-f0-9-]+$',
									errorMessage: 'Not a valid environment ID',
								},
							},
						],
					},
				],
			},
			{
				displayName: 'Session',
				name: 'sessionId',
				type: 'resourceLocator',
				default: { mode: 'list', value: '' },
				required: true,
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['get', 'getMessages', 'sendMessage'],
					},
				},
				description: 'The agent session to operate on',
				modes: [
					{
						displayName: 'From List',
						name: 'list',
						type: 'list',
						placeholder: 'Select a session...',
						typeOptions: {
							searchListMethod: 'searchSessions',
							searchable: true,
						},
					},
					{
						displayName: 'By ID',
						name: 'id',
						type: 'string',
						placeholder: 'e.g. 0b9c1f6e-5a55-4a0e-9d0b-6f5f3c1f2a11',
					},
				],
			},
			{
				displayName: 'Message',
				name: 'sessionMessage',
				type: 'string',
				typeOptions: {
					rows: 4,
				},
				required: true,
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['sendMessage'],
					},
				},
				default: '',
				placeholder: 'e.g. Also add tests for the login route',
				description: 'Next message for the agent. A session works on one message at a time, so sending while it is running fails.',
			},
			{
				displayName: 'Return All',
				name: 'returnAll',
				type: 'boolean',
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['getMany', 'getMessages'],
					},
				},
				default: false,
				description: 'Whether to return all results or only up to a given limit',
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['getMany', 'getMessages'],
						returnAll: [false],
					},
				},
				typeOptions: {
					minValue: 1,
					maxValue: 100,
				},
				default: 50,
				description: 'Max number of results to return',
			},
			{
				displayName: 'Options',
				name: 'messagesOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['getMessages'],
					},
				},
				options: [
					{
						displayName: 'Max Wait (Seconds)',
						name: 'maxWaitSeconds',
						type: 'number',
						typeOptions: {
							minValue: 5,
							maxValue: 3600,
						},
						default: 300,
						description: 'How long to wait for the agent to finish when Wait Until Idle is on. If the session is still running after that, the messages so far are returned with status "running".',
					},
					{
						displayName: 'Wait Until Idle',
						name: 'waitUntilIdle',
						type: 'boolean',
						default: false,
						description: 'Whether to wait until the agent has finished its turn before reading the messages',
					},
				],
			},
			{
				displayName: 'Options',
				name: 'sendOptions',
				type: 'collection',
				placeholder: 'Add Option',
				default: {},
				displayOptions: {
					show: {
						resource: ['agentSession'],
						operation: ['sendMessage'],
					},
				},
				options: [
					{
						displayName: 'Effort',
						name: 'effort',
						type: 'options',
						options: [
							{ name: 'Default', value: '' },
							{ name: 'High', value: 'high' },
							{ name: 'Low', value: 'low' },
							{ name: 'Max', value: 'max' },
							{ name: 'Medium', value: 'medium' },
							{ name: 'Ultra', value: 'ultra' },
							{ name: 'XHigh', value: 'xhigh' },
						],
						default: '',
						description: 'How much effort the model puts into the task. Which levels a model accepts depends on the model.',
					},
					{
						displayName: 'Model',
						name: 'model',
						type: 'resourceLocator',
						default: { mode: 'list', value: '' },
						description: 'Model the agent runs on. Leave empty to use the default model of the agent in this environment.',
						modes: [
							{
								displayName: 'From List',
								name: 'list',
								type: 'list',
								placeholder: 'Select a model...',
								typeOptions: {
									searchListMethod: 'searchSessionModels',
									searchable: true,
								},
							},
							{
								displayName: 'By ID',
								name: 'id',
								type: 'string',
								placeholder: 'e.g. sonnet',
							},
						],
					},
				],
			},
		],
	};

	methods = {
		listSearch: {
			async searchEnvironments(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const credentials = await this.getCredentials('cloudCliApi');
				const baseUrl = credentials.host as string;

				const response = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'cloudCliApi',
					{
						method: 'GET',
						url: `${baseUrl}/environments`,
						json: true,
					},
				);

				const environments = (response.environments || []) as IDataObject[];

				const results = environments
					.filter((env) => {
						if (!filter) return true;
						const name = (env.name as string) || '';
						const id = (env.id as string) || '';
						const subdomain = (env.subdomain as string) || '';
						const filterLower = filter.toLowerCase();
						return name.toLowerCase().includes(filterLower) || id.toLowerCase().includes(filterLower) || subdomain.toLowerCase().includes(filterLower);
					})
					.map((env) => ({
						name: `${env.name} (${env.status})`,
						value: env.id as string,
						url: env.access_url as string,
					}));

				return { results };
			},
			async searchProjectName(
				this: ILoadOptionsFunctions,
			): Promise<INodeListSearchResult> {
				const environmentId = this.getNodeParameter('agentEnvironmentId.value') as string;

				if (!environmentId) {
					return { results: [] };
				}

				const credentials = await this.getCredentials('cloudCliApi');
				const baseUrl = credentials.host as string;

				try {
					const response = await this.helpers.httpRequestWithAuthentication.call(
						this,
						'cloudCliApi',
						{
							method: 'GET',
							url: `${baseUrl}/environments/${environmentId}`,
							json: true,
						},
					);

					const environmentName = (response.name as string) || '';
					// Remove spaces from the project name
					const projectName = environmentName.replace(/\s+/g, '');

					const results = [
						{
							name: projectName,
							value: projectName,
						},
					];

					return { results };
				} catch {
					return { results: [] };
				}
			},
			async searchSessions(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const environmentId = this.getNodeParameter('sessionEnvironmentId.value') as string;
				if (!environmentId) {
					return { results: [] };
				}

				const credentials = await this.getCredentials('cloudCliApi');
				const baseUrl = credentials.host as string;

				const response = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'cloudCliApi',
					{
						method: 'GET',
						url: `${baseUrl}/agent/sessions`,
						qs: { environmentId, limit: 100 },
						json: true,
					},
				);

				const sessions = (response.sessions || []) as IDataObject[];
				const filterLower = (filter || '').toLowerCase();

				const results = sessions
					.filter((session) => {
						if (!filterLower) return true;
						const title = (session.title as string) || '';
						const id = (session.id as string) || '';
						return title.toLowerCase().includes(filterLower) || id.toLowerCase().includes(filterLower);
					})
					.map((session) => ({
						name: `${session.title || session.id} (${session.provider}, ${session.status})`,
						value: session.id as string,
					}));

				return { results };
			},
			async searchModels(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const environmentId = this.getNodeParameter('agentEnvironmentId.value') as string;
				const provider = (this.getNodeParameter('provider') as string) || 'claude';
				const credentials = await this.getCredentials('cloudCliApi');

				return await listProviderModels.call(
					this,
					credentials.host as string,
					environmentId,
					provider,
					filter,
				);
			},
			async searchSessionModels(
				this: ILoadOptionsFunctions,
				filter?: string,
			): Promise<INodeListSearchResult> {
				const environmentId = this.getNodeParameter('sessionEnvironmentId.value') as string;
				const sessionId = this.getNodeParameter('sessionId.value') as string;
				if (!environmentId || !sessionId) {
					return { results: [] };
				}

				const credentials = await this.getCredentials('cloudCliApi');
				const baseUrl = credentials.host as string;

				// A session keeps the agent it was started with, so its models are that agent's.
				const response = await this.helpers.httpRequestWithAuthentication.call(
					this,
					'cloudCliApi',
					{
						method: 'GET',
						url: `${baseUrl}/agent/sessions/${encodeURIComponent(sessionId)}`,
						qs: { environmentId },
						json: true,
					},
				);
				const provider = ((response.session as IDataObject)?.provider as string) || '';
				if (!provider) {
					return { results: [] };
				}

				return await listProviderModels.call(this, baseUrl, environmentId, provider, filter);
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const returnData: INodeExecutionData[] = [];

		const credentials = await this.getCredentials('cloudCliApi');
		const baseUrl = credentials.host as string;

		for (let itemIndex = 0; itemIndex < items.length; itemIndex++) {
			try {
				const resource = this.getNodeParameter('resource', itemIndex) as string;
				const operation = this.getNodeParameter('operation', itemIndex) as string;

				let responseData: IDataObject;

				if (resource === 'environment') {
					if (operation === 'list') {
						const status = this.getNodeParameter('status', itemIndex, '') as string;
						const queryParams = status ? `?status=${status}` : '';

						const response = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'GET',
								url: `${baseUrl}/environments${queryParams}`,
								json: true,
							},
						);

						// Extract environments array and return each as separate item
						const environments = (response.environments || []) as IDataObject[];
						for (const env of environments) {
							returnData.push({
								json: env,
								pairedItem: itemIndex,
							});
						}
						continue; // Skip the default push at the end
					} else if (operation === 'get') {
						const environmentIdValue = this.getNodeParameter('environmentId', itemIndex) as { value: string };
						const environmentId = environmentIdValue.value;

						responseData = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'GET',
								url: `${baseUrl}/environments/${environmentId}`,
								json: true,
							},
						);
					} else if (operation === 'create') {
						const name = this.getNodeParameter('name', itemIndex) as string;
						const subdomain = this.getNodeParameter('subdomain', itemIndex) as string;
						const githubUrl = this.getNodeParameter('githubUrl', itemIndex, '') as string;
						const githubToken = this.getNodeParameter('githubToken', itemIndex, '') as string;

						const body: IDataObject = { name, subdomain };
						if (githubUrl) body.github_url = githubUrl;
						if (githubToken) body.github_token = githubToken;

						responseData = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'POST',
								url: `${baseUrl}/environments`,
								body,
								json: true,
							},
						);
					} else if (operation === 'delete') {
						const environmentIdValue = this.getNodeParameter('environmentId', itemIndex) as { value: string };
						const environmentId = environmentIdValue.value;

						await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'DELETE',
								url: `${baseUrl}/environments/${environmentId}`,
								json: true,
							},
						);

						responseData = { deleted: true };
					} else if (operation === 'start') {
						const environmentIdValue = this.getNodeParameter('environmentId', itemIndex) as { value: string };
						const environmentId = environmentIdValue.value;

						responseData = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'POST',
								url: `${baseUrl}/environments/${environmentId}/start`,
								json: true,
							},
						);
					} else if (operation === 'stop') {
						const environmentIdValue = this.getNodeParameter('environmentId', itemIndex) as { value: string };
						const environmentId = environmentIdValue.value;

						responseData = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'POST',
								url: `${baseUrl}/environments/${environmentId}/stop`,
								json: true,
							},
						);
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex,
						});
					}
				} else if (resource === 'agent') {
					if (operation === 'execute') {
						const environmentIdValue = this.getNodeParameter('agentEnvironmentId', itemIndex) as { value: string };
						const environmentId = environmentIdValue.value;
						const additionalOptions = this.getNodeParameter('additionalOptions', itemIndex, {}) as IDataObject;

						// Get project name, default to environment name without spaces if not provided
						let projectName = '';
						const projectNameValue = additionalOptions.projectName as { value: string } | undefined;

						if (additionalOptions.runInWorkspaceRoot) {
							// The API runs the agent in /workspace itself when no project is named.
							projectName = '';
						} else if (projectNameValue && projectNameValue.value) {
							projectName = projectNameValue.value;
						} else {
							// Fetch environment details to get the name
							const envResponse = await this.helpers.httpRequestWithAuthentication.call(
								this,
								'cloudCliApi',
								{
									method: 'GET',
									url: `${baseUrl}/environments/${environmentId}`,
									json: true,
								},
							);
							const environmentName = (envResponse.name as string) || '';
							projectName = environmentName.replace(/\s+/g, '');
						}

						const message = this.getNodeParameter('message', itemIndex) as string;
						const provider = this.getNodeParameter('provider', itemIndex) as string;

						const body: IDataObject = {
							environmentId,
							message,
							provider,
						};
						if (projectName) {
							body.projectName = projectName;
						}

						const modelValue = additionalOptions.model as { value: string } | undefined;
						if (modelValue && modelValue.value) {
							body.model = modelValue.value;
						}
						if (additionalOptions.effort) {
							body.effort = additionalOptions.effort;
						}

						if (additionalOptions.createBranch) {
							body.createBranch = additionalOptions.createBranch;
						}
						if (additionalOptions.createPR) {
							body.createPR = additionalOptions.createPR;
						}
						if (additionalOptions.githubToken) {
							body.githubToken = additionalOptions.githubToken;
						}

						// Get the raw SSE stream response
						const rawResponse = await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'POST',
								url: `${baseUrl}/agent/execute`,
								headers: {
									'Content-Type': 'application/json',
								},
								body,
								json: false, // Get raw text response
								timeout: 600000, // 10 minutes timeout for long-running agent tasks
							},
						);

						// Parse SSE stream into events array
						try {
							const events: IDataObject[] = [];
							const lines = (rawResponse as string).split('\n');

							for (const line of lines) {
								// SSE format: each event starts with "data: "
								if (line.startsWith('data: ')) {
									const jsonStr = line.substring(6).trim(); // Remove 'data: ' prefix
									if (jsonStr) {
										try {
											const eventData = JSON.parse(jsonStr);
											events.push(eventData);
										} catch {
											// Skip lines that aren't valid JSON
											continue;
										}
									}
								}
								// Skip empty lines, comments (starting with ':'), and other SSE fields
							}

							// Check return format preference
							const returnFormat = additionalOptions.returnFormat || 'single';

							if (returnFormat === 'multiple') {
								// Return each event as a separate item
								for (const event of events) {
									returnData.push({
										json: event,
										pairedItem: itemIndex,
									});
								}
								continue; // Skip the default push at the end
							} else {
								// Return all events in a single item
								responseData = { events };
							}
						} catch (error) {
							// If parsing fails completely, return the raw response for debugging
							responseData = {
								raw_response: rawResponse,
								parse_error: error.message,
							};
						}
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex,
						});
					}
				} else if (resource === 'agentSession') {
					const environmentId = (
						this.getNodeParameter('sessionEnvironmentId', itemIndex) as { value: string }
					).value;

					if (operation === 'getMany') {
						const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
						const limit = returnAll
							? Infinity
							: (this.getNodeParameter('limit', itemIndex, 50) as number);

						const sessions: IDataObject[] = [];
						let offset = 0;
						let hasMore = true;
						while (hasMore && sessions.length < limit) {
							const page = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								'cloudCliApi',
								{
									method: 'GET',
									url: `${baseUrl}/agent/sessions`,
									qs: {
										environmentId,
										limit: Math.min(PAGE_SIZE, limit - sessions.length),
										offset,
									},
									json: true,
								},
							)) as IDataObject;
							const pageSessions = (page.sessions || []) as IDataObject[];
							sessions.push(...pageSessions);
							offset += pageSessions.length;
							hasMore = page.hasMore === true && pageSessions.length > 0;
						}

						for (const session of sessions) {
							returnData.push({
								json: { ...session, environmentId },
								pairedItem: itemIndex,
							});
						}
						continue; // Skip the default push at the end
					}

					const sessionId = (this.getNodeParameter('sessionId', itemIndex) as { value: string })
						.value;
					const sessionUrl = `${baseUrl}/agent/sessions/${encodeURIComponent(sessionId)}`;

					if (operation === 'get') {
						const response = (await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'GET',
								url: sessionUrl,
								qs: { environmentId },
								json: true,
							},
						)) as IDataObject;

						responseData = { ...((response.session as IDataObject) || response), environmentId };
					} else if (operation === 'getMessages') {
						const options = this.getNodeParameter('messagesOptions', itemIndex, {}) as IDataObject;
						const returnAll = this.getNodeParameter('returnAll', itemIndex, false) as boolean;
						const limit = returnAll
							? Infinity
							: (this.getNodeParameter('limit', itemIndex, 50) as number);

						if (options.waitUntilIdle) {
							const maxWaitSeconds = (options.maxWaitSeconds as number) || 300;
							const deadline = Date.now() + maxWaitSeconds * 1000;
							for (;;) {
								const state = (await this.helpers.httpRequestWithAuthentication.call(
									this,
									'cloudCliApi',
									{
										method: 'GET',
										url: `${sessionUrl}/messages`,
										qs: { environmentId, limit: 1 },
										json: true,
									},
								)) as IDataObject;
								if (state.status === 'idle' || Date.now() >= deadline) break;
								await sleep(SESSION_POLL_SECONDS * 1000);
							}
						}

						// The API counts pages from the newest message and returns each page
						// oldest first, so earlier pages go in front.
						let messages: IDataObject[] = [];
						let status = '';
						let total = 0;
						let offset = 0;
						let hasMore = true;
						while (hasMore && messages.length < limit) {
							const page = (await this.helpers.httpRequestWithAuthentication.call(
								this,
								'cloudCliApi',
								{
									method: 'GET',
									url: `${sessionUrl}/messages`,
									qs: {
										environmentId,
										limit: Math.min(PAGE_SIZE, limit - messages.length),
										offset,
									},
									json: true,
								},
							)) as IDataObject;
							const pageMessages = (page.messages || []) as IDataObject[];
							if (offset === 0) {
								status = (page.status as string) || '';
								total = (page.total as number) || 0;
							}
							messages = [...pageMessages, ...messages];
							offset += pageMessages.length;
							hasMore = page.hasMore === true && pageMessages.length > 0;
						}

						responseData = { sessionId, environmentId, status, total, messages };
					} else if (operation === 'sendMessage') {
						const message = this.getNodeParameter('sessionMessage', itemIndex) as string;
						const options = this.getNodeParameter('sendOptions', itemIndex, {}) as IDataObject;

						const body: IDataObject = { environmentId, message };
						const modelValue = options.model as { value: string } | undefined;
						if (modelValue && modelValue.value) {
							body.model = modelValue.value;
						}
						if (options.effort) {
							body.effort = options.effort;
						}

						const response = (await this.helpers.httpRequestWithAuthentication.call(
							this,
							'cloudCliApi',
							{
								method: 'POST',
								url: `${sessionUrl}/messages`,
								body,
								json: true,
							},
						)) as IDataObject;

						responseData = { ...((response.session as IDataObject) || response), environmentId };
					} else {
						throw new NodeOperationError(this.getNode(), `Unknown operation: ${operation}`, {
							itemIndex,
						});
					}
				} else {
					throw new NodeOperationError(this.getNode(), `Unknown resource: ${resource}`, {
						itemIndex,
					});
				}

				returnData.push({
					json: responseData,
					pairedItem: itemIndex,
				});
			} catch (error) {
				const details = apiErrorBody(error);
				const reason = apiErrorReason(details);
				if (this.continueOnFail()) {
					returnData.push({
						json: {
							error: reason || error.message,
							errorDetails: details ?? null,
						},
						pairedItem: itemIndex,
					});
				} else {
					if (error.context) {
						error.context.itemIndex = itemIndex;
					}
					if (reason) {
						// Show what the API said, not only n8n's text for the status code.
						throw new NodeOperationError(this.getNode(), error, {
							itemIndex,
							message: reason,
							description: error.description || error.message,
						});
					}
					if (error.context) {
						throw new NodeOperationError(this.getNode(), error, { itemIndex });
					}
					throw new NodeOperationError(this.getNode(), error, {
						itemIndex,
						description: `Failed to call CloudCLI API: ${error.message}`,
					});
				}
			}
		}

		return [returnData];
	}
}
