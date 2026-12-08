# Blink / Solana Action endpoint (optional)

`action.ts` serves an LP plan as a [Solana Action](https://solana.com/docs/advanced/actions):

- `GET /api/plan?pool=…&pair=…&dex=…&d=…&days=…&apr=…&il=…&net=…&p50=…&ploss=…[&range=…]` → card with the plan's numbers and a "Record plan on-chain" button
- `POST /api/plan?…` with `{"account": "<wallet>"}` → `{ transaction: <base64 unsigned tx> }` containing one SPL Memo instruction signed by that wallet (same builder as the web app, `src/lib/memo.ts`)
- `OPTIONS` and `/actions.json` with the CORS / `X-Action-Version` / `X-Blockchain-Ids` headers Blink clients expect

No secrets are needed. Deploy to a free Cloudflare Workers account:

```bash
cd blink && npx wrangler deploy        # set CLUSTER = "mainnet-beta" in wrangler.toml for mainnet receipts
```

Then open `https://dial.to/?action=solana-action:https://<your-worker>.workers.dev/api/plan?pool=…` to see the Blink.
Status: implemented and unit-tested (`src/lib/action.test.ts`), **not deployed** by us (no hosting account).
