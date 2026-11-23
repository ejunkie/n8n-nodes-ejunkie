import type { IAuthenticateGeneric, ICredentialTestRequest, ICredentialType, Icon, INodeProperties } from 'n8n-workflow';

// API key from ejunkie.net/sell -> AI agents -> Make an API key. API: https://ejunkie.net/docs/seller-api
export class EjunkieApi implements ICredentialType {
	name = 'ejunkieApi';

	displayName = 'Ejunkie API';

	icon: Icon = { light: 'file:../icons/ejunkie.svg', dark: 'file:../icons/ejunkie.dark.svg' };

	documentationUrl = 'https://ejunkie.net/docs/seller-api';

	properties: INodeProperties[] = [
		{
			displayName: 'API Key',
			name: 'apiKey',
			type: 'string',
			typeOptions: { password: true },
			default: '',
			required: true,
			description: 'Make one at ejunkie.net/sell: AI agents, then Make an API key. Starts with ej_.',
		},
		{
			displayName: 'Base URL',
			name: 'baseUrl',
			type: 'string',
			default: 'https://ejunkie.net',
			description: 'Leave as it is unless ejunkie support told you otherwise',
		},
	];

	authenticate: IAuthenticateGeneric = {
		type: 'generic',
		properties: { headers: { Authorization: '=Bearer {{$credentials.apiKey}}' } },
	};

	test: ICredentialTestRequest = {
		request: { baseURL: '={{$credentials.baseUrl}}/api/v1', url: '/me' },
	};
}
