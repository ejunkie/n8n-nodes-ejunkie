import type {
	IDataObject,
	IExecuteFunctions,
	IHttpRequestMethods,
	ILoadOptionsFunctions,
	INodeExecutionData,
	INodePropertyOptions,
	INodeType,
	INodeTypeDescription,
} from 'n8n-workflow';
import { NodeApiError, NodeConnectionTypes, NodeOperationError } from 'n8n-workflow';

// ejunkie's seller API (https://ejunkie.net/docs/seller-api). Errors come back as { "error": "..." }.
export async function ejunkieRequest(
	ctx: IExecuteFunctions | ILoadOptionsFunctions,
	method: IHttpRequestMethods,
	path: string,
	body?: IDataObject,
	qs?: IDataObject,
): Promise<IDataObject> {
	const cred = await ctx.getCredentials('ejunkieApi');
	const base = String(cred.baseUrl || 'https://ejunkie.net').replace(/\/$/, '');
	try {
		return (await ctx.helpers.httpRequestWithAuthentication.call(ctx, 'ejunkieApi', {
			method,
			url: `${base}/api/v1${path}`,
			body,
			qs,
			json: true,
		})) as IDataObject;
	} catch (e) {
		const err = e as { response?: { data?: { error?: string } }; cause?: { response?: { data?: { error?: string } } }; description?: string };
		const msg = err.response?.data?.error ?? err.cause?.response?.data?.error;
		throw new NodeApiError(ctx.getNode(), e as never, msg ? { message: msg } : {});
	}
}

const id = (p: string) => encodeURIComponent(p);

// Numbers and yes/no as the API wants them; empty fields left out; codes split on new lines and commas.
export function productBody(f: IDataObject): IDataObject {
	const b: IDataObject = {};
	for (const [k, v] of Object.entries(f)) if (v !== '' && v !== undefined && v !== null) b[k] = v;
	if (typeof b.codes === 'string') b.codes = b.codes.split(/[\n,]/).map((c) => c.trim()).filter(Boolean);
	return b;
}

export class Ejunkie implements INodeType {
	description: INodeTypeDescription = {
		displayName: 'ejunkie',
		name: 'ejunkie',
		icon: { light: 'file:../../icons/ejunkie.svg', dark: 'file:../../icons/ejunkie.dark.svg' },
		group: ['transform'],
		version: 1,
		subtitle: '={{$parameter["operation"] + ": " + $parameter["resource"]}}',
		description: 'Manage products and read sales in your ejunkie store',
		defaults: { name: 'ejunkie' },
		usableAsTool: true,
		inputs: [NodeConnectionTypes.Main],
		outputs: [NodeConnectionTypes.Main],
		credentials: [{ name: 'ejunkieApi', required: true }],
		properties: [
			{
				displayName: 'Resource',
				name: 'resource',
				type: 'options',
				noDataExpression: true,
				options: [
					{ name: 'Product', value: 'product' },
					{ name: 'Sale', value: 'sale' },
				],
				default: 'product',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['product'] } },
				options: [
					{ name: 'Add Codes', value: 'addCodes', action: 'Add codes to a product', description: 'Codes or licence keys; each buyer gets one' },
					{ name: 'Create', value: 'create', action: 'Create a product' },
					{ name: 'Get', value: 'get', action: 'Get a product' },
					{ name: 'Get Many', value: 'getAll', action: 'Get many products' },
					{ name: 'Publish', value: 'publish', action: 'Publish a product', description: 'Put it on sale' },
					{ name: 'Unpublish', value: 'unpublish', action: 'Unpublish a product', description: 'Take it off sale' },
					{ name: 'Update', value: 'update', action: 'Update a product' },
				],
				default: 'create',
			},
			{
				displayName: 'Operation',
				name: 'operation',
				type: 'options',
				noDataExpression: true,
				displayOptions: { show: { resource: ['sale'] } },
				options: [{ name: 'Get Many', value: 'getAll', action: 'Get many sales', description: 'Paid sales, newest first' }],
				default: 'getAll',
			},
			{
				displayName: 'Product Name or ID',
				name: 'productId',
				type: 'options',
				typeOptions: { loadOptionsMethod: 'getProducts' },
				required: true,
				default: '',
				description: 'Choose from the list, or specify an ID using an <a href="https://docs.n8n.io/code/expressions/">expression</a>',
				displayOptions: { show: { resource: ['product'], operation: ['get', 'update', 'addCodes', 'publish', 'unpublish'] } },
			},
			{
				displayName: 'Title',
				name: 'title',
				type: 'string',
				required: true,
				default: '',
				displayOptions: { show: { resource: ['product'], operation: ['create'] } },
			},
			{
				displayName: 'Price',
				name: 'price_usd',
				type: 'number',
				required: true,
				default: 0,
				typeOptions: { minValue: 0, numberPrecision: 2 },
				description: "In your store's currency (US$ or EUR)",
				displayOptions: { show: { resource: ['product'], operation: ['create'] } },
			},
			{
				displayName: 'Codes',
				name: 'codes',
				type: 'string',
				typeOptions: { rows: 4 },
				required: true,
				default: '',
				description: 'One per line (or comma-separated). Each buyer gets one; duplicates are skipped.',
				displayOptions: { show: { resource: ['product'], operation: ['addCodes'] } },
			},
			{
				displayName: 'Additional Fields',
				name: 'fields',
				type: 'collection',
				placeholder: 'Add Field',
				default: {},
				displayOptions: { show: { resource: ['product'], operation: ['create', 'update'] } },
				options: [
					{ displayName: 'Codes', name: 'codes', type: 'string', typeOptions: { rows: 4 }, default: '', description: 'Create only: codes to sell, one per line' },
					{ displayName: 'Description', name: 'description_md', type: 'string', typeOptions: { rows: 4 }, default: '', description: 'Markdown' },
					{ displayName: 'Pay What You Want', name: 'pay_what_you_want', type: 'boolean', default: false, description: 'Whether buyers may pay more than the price' },
					{ displayName: 'Price', name: 'price_usd', type: 'number', typeOptions: { minValue: 0, numberPrecision: 2 }, default: 0, description: 'Update only: the new price' },
					{ displayName: 'Publish', name: 'publish', type: 'boolean', default: false, description: 'Whether to put it on sale now instead of saving a draft (create only)' },
					{ displayName: 'Tagline', name: 'tagline', type: 'string', default: '', description: 'One line under the title' },
					{ displayName: 'Title', name: 'title', type: 'string', default: '', description: 'Update only: the new title' },
				],
			},
			{
				displayName: 'Days',
				name: 'days',
				type: 'number',
				typeOptions: { minValue: 1, maxValue: 365 },
				default: 30,
				description: 'How far back to look',
				displayOptions: { show: { resource: ['sale'], operation: ['getAll'] } },
			},
			{
				displayName: 'Limit',
				name: 'limit',
				type: 'number',
				typeOptions: { minValue: 1 },
				default: 50,
				description: 'Max number of results to return',
				displayOptions: { show: { resource: ['sale'], operation: ['getAll'] } },
			},
		],
	};

	methods = {
		loadOptions: {
			async getProducts(this: ILoadOptionsFunctions): Promise<INodePropertyOptions[]> {
				const r = await ejunkieRequest(this, 'GET', '/products');
				return ((r.products as IDataObject[]) ?? []).map((p) => ({ name: `${p.title} (${p.status})`, value: p.product_id as string }));
			},
		},
	};

	async execute(this: IExecuteFunctions): Promise<INodeExecutionData[][]> {
		const items = this.getInputData();
		const out: INodeExecutionData[] = [];
		for (let i = 0; i < items.length; i++) {
			try {
				const resource = this.getNodeParameter('resource', i) as string;
				const op = this.getNodeParameter('operation', i) as string;
				let r: IDataObject | IDataObject[];
				if (resource === 'sale') {
					const q = { days: this.getNodeParameter('days', i), limit: this.getNodeParameter('limit', i) } as IDataObject;
					r = ((await ejunkieRequest(this, 'GET', '/sales', undefined, q)).sales as IDataObject[]) ?? [];
				} else if (op === 'getAll') {
					r = ((await ejunkieRequest(this, 'GET', '/products')).products as IDataObject[]) ?? [];
				} else if (op === 'create') {
					const f = productBody(this.getNodeParameter('fields', i, {}) as IDataObject);
					delete f.price_usd;
					delete f.title;
					r = await ejunkieRequest(this, 'POST', '/products', {
						...f,
						title: this.getNodeParameter('title', i) as string,
						price_usd: this.getNodeParameter('price_usd', i) as number,
					});
				} else {
					const p = this.getNodeParameter('productId', i) as string;
					if (op === 'get') r = await ejunkieRequest(this, 'GET', `/products/${id(p)}`);
					else if (op === 'update') {
						const f = productBody(this.getNodeParameter('fields', i, {}) as IDataObject);
						delete f.codes;
						delete f.publish;
						r = await ejunkieRequest(this, 'PATCH', `/products/${id(p)}`, f);
					} else if (op === 'addCodes') {
						r = await ejunkieRequest(this, 'POST', `/products/${id(p)}/codes`, productBody({ codes: this.getNodeParameter('codes', i) as string }));
						r = { product_id: p, ...r };
					} else if (op === 'publish' || op === 'unpublish') r = await ejunkieRequest(this, 'POST', `/products/${id(p)}/${op}`);
					else throw new NodeOperationError(this.getNode(), `Unknown operation: ${op}`, { itemIndex: i });
				}
				for (const x of Array.isArray(r) ? r : [r]) out.push({ json: x, pairedItem: { item: i } });
			} catch (e) {
				if (this.continueOnFail()) {
					out.push({ json: { error: (e as Error).message }, pairedItem: { item: i } });
					continue;
				}
				// ejunkieRequest already gives a NodeApiError with ejunkie's message; this keeps that message and adds the item.
				throw new NodeOperationError(this.getNode(), e as Error, { itemIndex: i });
			}
		}
		return [out];
	}
}
