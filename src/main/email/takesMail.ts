import dns from 'node:dns/promises';

type Lookup = Pick<typeof dns, 'resolveMx' | 'resolve4'>;

/**
 * False only when a domain surely takes no email: it does not exist, or says so itself (a "null MX").
 * Anything unclear (no internet, a slow name server) counts as yes. Only the domain is looked up,
 * never the address: no server can be asked safely whether one mailbox exists.
 */
export async function takesMail(domain: string, look: Lookup = dns, waitMs = 5000): Promise<boolean> {
  const none = (e: unknown) => ['ENOTFOUND', 'ENODATA'].includes((e as NodeJS.ErrnoException)?.code ?? '');
  const ask = async () => {
    try {
      const mx = await look.resolveMx(domain);
      if (mx.length) return mx.some((m) => m.exchange && m.exchange !== '.');
    } catch (e) {
      if (!none(e)) return true;
    }
    // Without a mail record, email goes to the domain's own address, when it has one.
    try {
      return (await look.resolve4(domain)).length > 0;
    } catch (e) {
      return !none(e);
    }
  };
  let t: NodeJS.Timeout | undefined;
  try {
    return await Promise.race([ask(), new Promise<boolean>((r) => (t = setTimeout(() => r(true), waitMs)))]);
  } finally {
    clearTimeout(t);
  }
}
