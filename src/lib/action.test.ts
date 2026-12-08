import { describe, it, expect } from 'vitest';
import { handle } from '../../blink/action';
import { parseMemoTransaction } from './memo';

const POOL = 'Czfq3xZZDmsdGdUyrNLtRhGc47cXcZtLG4crryfu44zE';
const ACCT = 'yGQsQmBCsqpCrH4FPNkLFHHBnm6ypX2PKEbSGzpPHuA';
const BH = 'GmR7NKaYs4jFyJXQJ8JHrcH9YPpe6KrThKAybZ3KczR2';
const q = `pool=${POOL}&pair=SOL/USDC&dex=Orca&d=1000&days=30&apr=0.12&il=-0.004&net=0.003&p50=0.001&ploss=0.47`;
const fakeRpc = (async () => new Response(JSON.stringify({ result: { value: { blockhash: BH } } }))) as unknown as typeof fetch;

describe('Solana Action (Blink) endpoint', () => {
  it('GET returns an action card with CORS + action headers', async () => {
    const r = await handle(new Request(`https://x.dev/api/plan?${q}`));
    expect(r.status).toBe(200);
    expect(r.headers.get('access-control-allow-origin')).toBe('*');
    expect(r.headers.get('x-action-version')).toBeTruthy();
    const j: any = await r.json();
    expect(j.type).toBe('action');
    expect(j.title).toBe('LP plan: SOL/USDC on Orca');
    expect(j.description).toContain('+12.00%');
    expect(j.links.actions[0].href).toContain('/api/plan?');
  });
  it('POST returns an unsigned memo transaction for the account', async () => {
    const r = await handle(new Request(`https://x.dev/api/plan?${q}`, { method: 'POST', body: JSON.stringify({ account: ACCT }) }), {}, fakeRpc);
    expect(r.status).toBe(200);
    const j: any = await r.json();
    const tx = Uint8Array.from(Buffer.from(j.transaction, 'base64'));
    const p = parseMemoTransaction(tx);
    expect(p.payer).toBe(ACCT);
    expect(p.blockhash).toBe(BH);
    expect(p.memo).toContain(`pool=${POOL}`);
    expect(p.memo).toContain('avgLpAPR7d=12.00%');
  });
  it('validates input and answers OPTIONS / actions.json', async () => {
    expect((await handle(new Request('https://x.dev/api/plan?pool=bad'))).status).toBe(400);
    expect((await handle(new Request(`https://x.dev/api/plan?${q}`, { method: 'POST', body: '{"account":"nope"}' }), {}, fakeRpc)).status).toBe(400);
    expect((await handle(new Request(`https://x.dev/api/plan?${q}`, { method: 'OPTIONS' }))).status).toBe(204);
    const a: any = await (await handle(new Request('https://x.dev/actions.json'))).json();
    expect(a.rules[0].apiPath).toBe('/api/plan');
  });
});
