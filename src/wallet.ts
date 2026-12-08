/**
 * Wallet connection via the Wallet Standard (Phantom, Solflare, Backpack… all register themselves),
 * with a fallback to the legacy injected providers (window.phantom.solana / window.solflare).
 * Read-only: we only request the public key. No signing.
 */
import { getWallets } from '@wallet-standard/app';

export interface WalletOption { name: string; icon?: string; connect: () => Promise<string>; disconnect?: () => Promise<void> }

export function detectWallets(): WalletOption[] {
  const out: WalletOption[] = [];
  const seen = new Set<string>();
  try {
    const { get } = getWallets();
    for (const w of get()) {
      const isSolana = w.chains.some((c) => c.startsWith('solana:'));
      const connectFeat = (w.features as any)['standard:connect'];
      if (!isSolana || !connectFeat) continue;
      seen.add(w.name.toLowerCase());
      out.push({
        name: w.name,
        icon: w.icon,
        connect: async () => {
          const { accounts } = await connectFeat.connect();
          const acc = accounts?.[0] ?? w.accounts[0];
          if (!acc) throw new Error('Wallet returned no account');
          return acc.address;
        },
        disconnect: async () => { await (w.features as any)['standard:disconnect']?.disconnect?.(); },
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
    });
  }
  return out;
}

export const INSTALL_LINKS = [
  { name: 'Phantom', url: 'https://phantom.com/download' },
  { name: 'Solflare', url: 'https://solflare.com/download' },
];
