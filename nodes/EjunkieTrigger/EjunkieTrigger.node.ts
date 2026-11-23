import { createHmac, timingSafeEqual } from 'crypto';
import type {
	IDataObject,
	IHookFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
	IWebhookFunctions,
	IWebhookResponseData,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes } from 'n8n-workflow';

async function request(ctx: IHookFunctions | ILoadOptionsFunctions, method: IHttpRequestMethods, path: string, body?: IDataObject) {
	const cred = await ctx.getCredentials('ejunkieApi');
	const base = String(cred.baseUrl || 'https://ejunkie.net').replace(/\/$/, '');
	try {
		return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'ejunkieApi', { method, url: `${base}/api/v1${path}`, body, json: true })) as IDataObject;
	} catch (e) {
		const err = e as { response?: { data?: { error?: string } }; cause?: { response?: { data?: { error?: string } } } };
		const msg = err.response?.data?.error ?? err.cause?.response?.data?.error;
		throw new NodeApiError(ctx.getNode(), e as never, msg ? { message: msg } : {});
	}
}

// `ejunkie-signature: t=<unix>,v1=<hex HMAC-SHA256 of "t.body">`, keyed with the secret we got when adding the webhook.
export function signatureOk(secret: string, raw: string, header: string, now = Date.now()) {
	const t = /t=(\d+)/.exec(header)?.[1];
	const v1 = /v1=([0-9a-f]{64})/.exec(header)?.[1];
	if (!t || !v1 || Math.abs(now / 1000 - Number(t)) > 300) return false;
	const want = createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex');
	return timingSafeEqual(Buffer.from(want), Buffer.from(v1));
}

// New Sale: activating the workflow adds a webhook in the seller's store (POST /webhooks); deactivating removes it.
export class EjunkieTrigger implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'ejunkie Trigger',
		name: 'ejunkieTrigger',
		icon: { light: 'file:../../icons/ejunkie.svg', dark: 'file:../../icons/ejunkie.dark.svg' },
		group: ['trigger'],
		version: 1,
		subtitle: 'New sale',
		description: 'Starts the workflow when a buyer pays for one of your products',
		defaults: { name: 'ejunkie Trigger' },
		inputs: [],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'ejunkieApi', required: true }],
		webhooks: [{ name: 'default', httpMethod: 'POST', responseMode: 'onReceived', path: 'webhook' }],
		properties: [
			{
				displayName: 'Product Names or IDs',
				name: 'productIds',
				type: 'multiOptions',
				typeOptions: { loadOptionsMethod: 'getProducts' },
				default: [],
				description: 'Only these products. Leave empty for every sale. Choose from the list, or specify IDs using an <a href="https://docs.n8n.io/code/expressions/">expression</a>.',
			},
		],
	};

	methods = {
		loadOptions: {
			async getProducts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const r = await request(this, 'GET', '/products');
				return ((r.products as IDataObject[]) ?? []).map((p) => ({ name: `${p.title} (${p.status})`, value: p.product_id as string }));
			},
		},
	};

	webhookMethods = {
		default: {
			async checkExists(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				const url = this.getNodeWebhookUrl('default');
				const hooks = ((await request(this, 'GET', '/webhooks')).webhooks as IDataObject[]) ?? [];
				const mine = hooks.find((h) => h.url === url && (!data.webhookId || h.id === data.webhookId));
				if (mine && data.webhookId === mine.id && data.secret) return true;
				// One we can't verify (secret lost) or a stale id: start fresh.
				if (mine) await request(this, 'DELETE', `/webhooks/${encodeURIComponent(mine.id as string)}`);
				delete data.webhookId;
				delete data.secret;
				return false;
			},
			async create(this: IHookFunctions): Promise<boolean> {
				const r = await request(this, 'POST', '/webhooks', { url: this.getNodeWebhookUrl('default'), events: ['order.paid'] });
				const data = this.getWorkflowStaticData('node');
				data.webhookId = r.id;
				data.secret = r.secret;
				return true;
			},
			async delete(this: IHookFunctions): Promise<boolean> {
				const data = this.getWorkflowStaticData('node');
				if (data.webhookId) {
					try {
						await request(this, 'DELETE', `/webhooks/${encodeURIComponent(data.webhookId as string)}`);
					} catch (e) {
						if (!/not found|no such/i.test((e as Error).message)) return false;
					}
				}
				delete data.webhookId;
				delete data.secret;
				return true;
			},
		},
	};

	async webhook(this: IWebhookFunctions): Promise<IWebhookResponseData> {
		const req = this.getRequestObject() as unknown as { rawBody?: Buffer; headers: Record<string, string | undefined> };
		const secret = this.getWorkflowStaticData('node').secret as string | undefined;
		const raw = req.rawBody?.toString('utf8');
		// Refuse anything that isn't signed by ejunkie (when n8n gives us the raw body to check it).
		if (secret && raw !== undefined && !signatureOk(secret, raw, req.headers['ejunkie-signature'] ?? '')) {
			const res = this.getResponseObject();
			res.status(401).send('bad signature');
			return { noWebhookResponse: true };
		}
		const ev = this.getBodyData() as IDataObject;
		const sale = ev.data as IDataObject | undefined;
		const only = this.getNodeParameter('productIds', []) as string[];
		if (ev.type !== 'order.paid' || !sale || (only.length && !only.includes(sale.product_id as string))) return {}; // pings, other products
		return { workflowData: [this.helpers.returnJsonArray([{ ...sale, event_id: ev.id }])] };
	}
}
