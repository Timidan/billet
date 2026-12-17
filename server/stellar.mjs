import { Address, nativeToScVal, scValToNative, xdr } from '@stellar/stellar-sdk';
import { setTimeout as wait } from 'node:timers/promises';

const symbol = name => nativeToScVal(name, { type: 'symbol' }).toXdr('base64');

const temporary = status => status === 408 || status === 429 || status >= 500;

// Retry only transport failures, temporary HTTP responses and an explicitly busy RPC.
export async function retryTransient(request) {
  for (let attempt = 0; ; attempt++) {
    try {
      const result = await request(attempt);
      if (attempt === 2 || (!temporary(result?.status) && result?.status !== 'TRY_AGAIN_LATER')) return result;
      await result.body?.cancel();
    } catch (error) {
      const network = error.name === 'TimeoutError' || error.message === 'fetch failed' ||
        ['ECONNRESET', 'ETIMEDOUT', 'ECONNABORTED', 'EAI_AGAIN', 'UND_ERR_SOCKET'].includes(error.cause?.code ?? error.code);
      if (attempt === 2 || (!network && !temporary(error.response?.status))) throw error;
    }
    await wait(500 * 2 ** attempt);
  }
}

export async function getEvents({ url, treasury, token }, { start_ledger, paging_token }) {
  const address = new Address(treasury).toScVal().toXdr('base64');
  const transfer = symbol('transfer');
  const filters = [
    { type: 'contract', contractIds: [token], topics: [
      [transfer, '*', address, '*'], [transfer, address, '*', '*'],
    ] },
    { type: 'contract', contractIds: [treasury], topics: [
      [symbol('distributed'), '*'], [symbol('unclaimed'), '*', '*'], [symbol('claimed'), '*'],
    ] },
  ];
  async function rpc(method, params) {
    const response = await retryTransient(() => fetch(url, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: AbortSignal.timeout(30_000),
    }));
    if (temporary(response.status)) throw new Error('RPC HTTP ' + response.status);
    const { result, error } = await response.json();
    if (error) {
      const message = [error.message, JSON.stringify(error.data)].filter(Boolean).join(' ');
      const stale = /expired|too old|retention|older than|before .*oldest|outside .*range|out of range/i;
      const invalidStart = /start.?ledger must be (?:within|between|in|>=)/i;
      if (paging_token && (stale.test(message) || invalidStart.test(message))) {
        throw Object.assign(new Error('GAP: saved cursor outside RPC history. ' + message), { code: 'GAP' });
      }
      throw new Error(message);
    }
    if (!response.ok) throw new Error('RPC HTTP ' + response.status);
    return result;
  }

  // An expired startLedger can be rejected before getEvents returns its bounds.
  if (!paging_token) {
    const { oldestLedger } = await rpc('getHealth');
    if (start_ledger < oldestLedger) throw gap(start_ledger, oldestLedger);
  }
  const position = paging_token ? { pagination: { cursor: paging_token } } : { startLedger: start_ledger };
  const page = await rpc('getEvents', { filters, ...position });
  if (!paging_token && start_ledger < page.oldestLedger) throw gap(start_ledger, page.oldestLedger);
  return page;
}

function gap(start, oldest) {
  const error = new Error(`GAP: ledgers ${start}..${oldest - 1} unrecoverable from this RPC`);
  error.code = 'GAP';
  return error;
}

export function decodeEvent(event, { treasury, token }) {
  const { topic, contractId } = event;
  if (event.type !== 'contract' || event.inSuccessfulContractCall === false) return;
  const decode = raw => xdr.ScVal.fromXdr(raw, 'base64');
  const topics = topic.map(decode);
  if (topics[0]?.type !== 'scvSymbol') return;
  const name = scValToNative(topics[0]);
  if (contractId === token && name === 'transfer' && topics.length === 4 &&
      topics[1].type === 'scvAddress' && topics[2].type === 'scvAddress' &&
      topics[3].type === 'scvString') {
    const from = scValToNative(topics[1]);
    if (from === treasury || scValToNative(topics[2]) !== treasury) return;
    const value = decode(event.value);
    if (value.type === 'scvI128') {
      const amount = scValToNative(value);
      return amount > 0n ? { from, amount, mux: null } : undefined;
    }
    if (value.type === 'scvMap') {
      const { amount, to_muxed_id: mux } = scValToNative(value);
      if (typeof amount === 'bigint' && typeof mux === 'bigint') {
        return amount > 0n ? { from, amount, mux } : undefined;
      }
    }
    throw new Error('Invalid SAC transfer value for ' + event.id);
  }
  if (contractId === treasury && name === 'claimed' && topics.length === 2 &&
      topics[1].type === 'scvAddress') {
    const amount = decode(event.value);
    if (amount.type !== 'scvI128') throw new Error('Invalid claim amount for ' + event.id);
    return { payee: scValToNative(topics[1]), amount: scValToNative(amount) };
  }
  if (contractId === treasury && name === 'distributed' && topics.length === 2 &&
      topics[1].type === 'scvU32') {
    const [total, legs] = scValToNative(decode(event.value));
    return { version: scValToNative(topics[1]), total, legs };
  }
}
