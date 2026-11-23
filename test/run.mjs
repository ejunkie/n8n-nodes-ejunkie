// Runs the built n8n nodes (dist/) against a real ejunkie with EJUNKIE_KEY (a test store's key), using a small
// stand-in for n8n's runtime. scripts/e2e-integrations.mjs makes the key and runs this (after npm run build).
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const { Ejunkie } = require("../dist/nodes/Ejunkie/Ejunkie.node.js");
const { EjunkieTrigger, signatureOk } = require("../dist/nodes/EjunkieTrigger/EjunkieTrigger.node.js");
const { EjunkieApi } = require("../dist/credentials/EjunkieApi.credentials.js");

const key = process.env.EJUNKIE_KEY;
const baseUrl = (process.env.EJUNKIE_BASE || "https://ejunkie.net").replace(/\/$/, "");
if (!key) throw new Error("EJUNKIE_KEY missing (run through scripts/e2e-integrations.mjs)");
let failures = 0;
const check = (ok, what) => (ok ? console.log(`ok: ${what}`) : (failures++, console.error(`FAIL: ${what}`)));
const created = [];
const cred = new EjunkieApi();

// n8n's httpRequestWithAuthentication: apply the credential's header, throw like n8n on 4xx/5xx.
async function http(name, o) {
  const auth = cred.authenticate.properties.headers.Authorization.replace(/^=/, "").replace("{{$credentials.apiKey}}", key);
  const url = new URL(o.url);
  for (const [k, v] of Object.entries(o.qs ?? {})) url.searchParams.set(k, String(v));
  const res = await fetch(url, { method: o.method, headers: { Authorization: auth, ...(o.body ? { "content-type": "application/json" } : {}) }, body: o.body ? JSON.stringify(o.body) : undefined });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw Object.assign(new Error(`Request failed with status code ${res.status}`), { response: { status: res.status, data } });
  return data;
}
const node = { name: "ejunkie", type: "n8n-nodes-ejunkie.ejunkie", typeVersion: 1, parameters: {} };
const staticData = {};
function ctx(params, extra = {}) {
  return {
    getCredentials: async () => ({ apiKey: key, baseUrl }),
    helpers: { httpRequestWithAuthentication: http, returnJsonArray: (a) => a.map((json) => ({ json })) },
    getNode: () => node,
    getInputData: () => [{ json: {} }],
    getNodeParameter: (n, i, d) => (n in params ? params[n] : d),
    continueOnFail: () => false,
    getWorkflowStaticData: () => staticData,
    ...extra,
  };
}
const run = async (params) => (await new Ejunkie().execute.call(ctx(params)))[0].map((x) => x.json);

try {
  // Credential test request points at /me.
  check(cred.test.request.url === "/me", "credential test calls GET /me");
  const [p] = await run({ resource: "product", operation: "create", title: "n8n check", price_usd: 3, fields: { codes: "N-1\nN-2", tagline: "", publish: false } });
  created.push(p.product_id);
  check(p.status === "draft" && p.codes_left === 2 && p.tagline === null, "Create (draft, 2 codes, empty tagline left out)");
  const [u] = await run({ resource: "product", operation: "update", productId: p.product_id, fields: { tagline: "From n8n", codes: "ignored" } });
  check(u.tagline === "From n8n", "Update");
  const [c] = await run({ resource: "product", operation: "addCodes", productId: p.product_id, codes: "N-3, N-4\nN-4" });
  check(c.added === 2 && c.codes_left === 4, `Add Codes (${JSON.stringify(c)})`);
  const [g] = await run({ resource: "product", operation: "get", productId: p.product_id });
  check(g.product_id === p.product_id, "Get");
  check((await run({ resource: "product", operation: "getAll" })).some((x) => x.product_id === p.product_id), "Get Many products");
  check((await run({ resource: "product", operation: "unpublish", productId: p.product_id }))[0].status === "draft", "Unpublish");
  check(Array.isArray(await run({ resource: "sale", operation: "getAll", days: 30, limit: 5 })), "Get Many sales");
  const opts = await new Ejunkie().methods.loadOptions.getProducts.call(ctx({}));
  check(opts.some((o) => o.value === p.product_id), "product list for dropdowns");
  try {
    await run({ resource: "product", operation: "addCodes", productId: "00000000-0000-4000-8000-00000000dead", codes: "x" });
    check(false, "unknown product refused");
  } catch (e) {
    check(/not found/i.test(e.message), `unknown product: ${e.message}`);
  }

  // Trigger: activate -> webhook added, deactivate -> removed.
  const hookUrl = `https://n8n.example.com/webhook/ejunkie-check-${Date.now()}`;
  const hooks = ctx({ productIds: [] }, { getNodeWebhookUrl: () => hookUrl });
  const t = new EjunkieTrigger();
  check((await t.webhookMethods.default.checkExists.call(hooks)) === false, "trigger: no webhook yet");
  await t.webhookMethods.default.create.call(hooks);
  check(staticData.webhookId && /^whsec_/.test(staticData.secret), "trigger: activate adds a webhook");
  check((await t.webhookMethods.default.checkExists.call(hooks)) === true, "trigger: found again");
  const secret = staticData.secret;

  // Incoming POSTs.
  const sale = { ...require("./sample-sale.json"), product_id: p.product_id };
  const send = async (ev, sig, productIds = []) => {
    const raw = JSON.stringify(ev);
    let status = 200;
    const r = await t.webhook.call(
      ctx({ productIds }, {
        getRequestObject: () => ({ rawBody: Buffer.from(raw), headers: { "ejunkie-signature": sig ?? sign(raw) } }),
        getResponseObject: () => ({ status: (s) => ((status = s), { send: () => {} }) }),
        getBodyData: () => JSON.parse(raw),
      }),
    );
    return { r, status };
  };
  const sign = (raw, s = secret, ts = Math.floor(Date.now() / 1000)) => `t=${ts},v1=${createHmac("sha256", s).update(`${ts}.${raw}`).digest("hex")}`;
  const ev = { id: "evt-1", type: "order.paid", created_at: new Date().toISOString(), data: sale };
  const ok = await send(ev);
  check(ok.r.workflowData?.[0]?.[0]?.json.order_id === sale.order_id, "trigger: signed sale starts the workflow");
  const forged = await send(ev, sign(JSON.stringify(ev), "whsec_wrong"));
  check(forged.status === 401 && forged.r.noWebhookResponse, "trigger: wrong signature refused (401)");
  const old = await send(ev, sign(JSON.stringify(ev), secret, Math.floor(Date.now() / 1000) - 3600));
  check(old.status === 401, "trigger: hour-old signature refused");
  check(!(await send({ ...ev, type: "ping" })).r.workflowData, "trigger: ping ignored");
  check(!(await send(ev, undefined, ["other-product"])).r.workflowData, "trigger: other product filtered out");
  check(signatureOk("s", "b", sign("b", "s")) && !signatureOk("s", "b", "t=1,v1=00"), "signature helper");

  check((await t.webhookMethods.default.delete.call(hooks)) === true && !staticData.webhookId, "trigger: deactivate removes it");
  check((await t.webhookMethods.default.checkExists.call(hooks)) === false, "trigger: gone from the store");
} catch (e) {
  failures++;
  console.error("FAIL:", e);
}
console.log(`CREATED ${JSON.stringify(created)}`);
console.log(failures ? `${failures} FAILED` : "all passed");
process.exit(failures ? 1 : 0);
