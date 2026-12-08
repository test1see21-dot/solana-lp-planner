/**
 * Wallet connection via the Wallet Standard (Phantom, Solflare, Backpack… all register themselves),
 * with a fallback to the legacy injected providers (window.phantom.solana / window.solflare).
 * Connecting only requests the public key. The one optional signature is the opt-in "plan receipt"
 * Memo transaction (src/lib/memo.ts), which the user reviews and approves in their wallet.
 */
import { getWallets } from '@wallet-standard/app';
import { base58Encode } from './lib/solana';
import type { Cluster } from './lib/memo';

export interface WalletOption {
  name: string;
  icon?: string;
  connect: () => Promise<string>;
  disconnect?: () => Promise<void>;
  /** Sign the wire transaction (one empty signature slot) and either send it (returns base58 signature)
   *  or return the signed bytes for the app to broadcast. */
  sign?: (tx: Uint8Array, message: Uint8Array, cluster: Cluster) => Promise<{ signature?: string; signed?: Uint8Array }>;
}

const chainOf = (c: Cluster) => (c === 'devnet' ? 'solana:devnet' : 'solana:mainnet');

export function detectWallets(): WalletOption[] {
  const out: WalletOption[] = [];
  const seen = new Set<string>();
  try {
    const { get } = getWallets();
    for (const w of get()) {
      const isSolana = w.chains.some((c) => c.startsWith('solana:'));
      const f = w.features as any;
      const connectFeat = f['standard:connect'];
      if (!isSolana || !connectFeat) continue;
      seen.add(w.name.toLowerCase());
      let account: any = null;
      out.push({
        name: w.name,
        icon: w.icon,
        connect: async () => {
          const { accounts } = await connectFeat.connect();
          account = accounts?.[0] ?? w.accounts[0];
          if (!account) throw new Error('Wallet returned no account');
          return account.address;
        },
        disconnect: async () => { await f['standard:disconnect']?.disconnect?.(); },
        sign: async (tx, _msg, cluster) => {
          if (!account) throw new Error('Wallet not connected');
          const chain = chainOf(cluster);
          if (f['solana:signAndSendTransaction']) {
            const [r] = await f['solana:signAndSendTransaction'].signAndSendTransaction({ account, chain, transaction: tx });
            return { signature: base58Encode(r.signature) };
          }
          if (f['solana:signTransaction']) {
            const [r] = await f['solana:signTransaction'].signTransaction({ account, chain, transaction: tx });
            return { signed: r.signedTransaction };
          }
          throw new Error(`${w.name} does not support signing transactions`);
        },
      });
    }
  } catch { /* wallet-standard unavailable */ }
  const g = window as any;
  const legacy: [string, any][] = [['Phantom', g.phantom?.solana ?? (g.solana?.isPhantom ? g.solana : null)], ['Solflare', g.solflare]];
  for (const [name, prov] of legacy) {
    if (!prov || seen.has(name.toLowerCase())) continue;
    out.push({
      name,
      connect: async () => {
        const r = await prov.connect();
        const pk = r?.publicKey ?? prov.publicKey;
        return pk.toString();
      },
      disconnect: async () => { await prov.disconnect?.(); },
      sign: prov.request ? async (_tx, msg) => {
        // legacy provider API: the message is passed base58-encoded
        const r = await prov.request({ method: 'signAndSendTransaction', params: { message: base58Encode(msg) } });
        return { signature: r?.signature };
      } : undefined,
    });
  }
  return out;
}

export const INSTALL_LINKS = [
  { name: 'Phantom', url: 'https://phantom.com/download' },
  { name: 'Solflare', url: 'https://solflare.com/download' },
];
