/**
 * Resale quotes for the Quotes page and the chat: the shop's own surplus
 * offers, and offers from other shops in the same city. On the server when it
 * has the endpoints; until then the shop's offers stay on the phone and the
 * nearby list shows labelled samples (see quotes.ts). An api can be injected
 * for tests.
 */
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import { config } from '../config';
import { log } from '../log';
import {
  createLocalQuotesApi,
  createRestQuotesApi,
  type NearbyQuote,
  type QuoteDraft,
  type QuotesApi,
  type ResaleQuote,
  type Seller,
} from './quotes';

interface QuotesContextValue {
  seller: Seller;
  mine: ResaleQuote[];
  nearby: NearbyQuote[];
  /** The nearby offers are examples, not real shops. */
  nearbySample: boolean;
  /** idle: not asked for yet; loading; ready; failed (server unreachable). */
  status: 'idle' | 'loading' | 'ready' | 'failed';
  /** These throw when the server can't be reached: show it, don't hang. */
  save(draft: QuoteDraft): Promise<ResaleQuote>;
  setStatus(id: string, status: ResaleQuote['status']): Promise<void>;
  remove(id: string): Promise<void>;
  /** Loads both lists; calls made while one is in flight share it. */
  refresh(): Promise<void>;
}

const QuotesContext = createContext<QuotesContextValue | null>(null);

type Props = {
  seller: Seller;
  api?: QuotesApi;
  /** Show sample nearby offers while the server can't share real ones. */
  samples?: boolean;
  children: ReactNode;
};

type Loaded = {
  mine: ResaleQuote[];
  nearby: NearbyQuote[];
  sample: boolean;
  status: QuotesContextValue['status'];
};

const upsert = (list: ResaleQuote[], quote: ResaleQuote) =>
  list.some(q => q.id === quote.id)
    ? list.map(q => (q.id === quote.id ? quote : q))
    : [quote, ...list];

/**
 * Nothing is fetched at app start: the Quotes page calls refresh() when it
 * opens, so a slow server never sits on the startup path. A save updates the
 * list from what the server returned instead of fetching both lists again.
 */
export function QuotesProvider({
  seller,
  api: injected,
  samples = true,
  children,
}: Props) {
  const { shop_id: shopId, city } = seller;
  const api = useMemo(() => {
    if (injected) return injected;
    const local = createLocalQuotesApi(shopId, city, { samples });
    return config.USE_MOCK
      ? local
      : createRestQuotesApi(config.API_URL, shopId, local);
  }, [injected, shopId, city, samples]);

  const [data, setData] = useState<Loaded>({
    mine: [],
    nearby: [],
    sample: true,
    status: 'idle',
  });
  const inFlight = useRef<Promise<void> | null>(null);
  // A new shop or api: start over (and ignore answers meant for the old one).
  const generation = useRef(0);
  useEffect(() => {
    generation.current += 1;
    inFlight.current = null;
  }, [api]);

  const refresh = useCallback(() => {
    if (inFlight.current) return inFlight.current;
    const mineGen = generation.current;
    setData(d => ({
      ...d,
      status: d.status === 'ready' ? 'ready' : 'loading',
    }));
    const run = Promise.all([api.listMine(), api.listNearby()])
      .then(([mine, around]) => {
        if (mineGen !== generation.current) return;
        setData({
          mine,
          nearby: around.quotes.filter(q => q.shop_id !== shopId),
          sample: around.sample,
          status: 'ready',
        });
      })
      .catch(error => {
        if (mineGen !== generation.current) return;
        log.error('quotes', 'could not load resale quotes', error);
        // Keep whatever was showing; just say it couldn't refresh.
        setData(d => ({
          ...d,
          status: d.status === 'ready' ? 'ready' : 'failed',
        }));
      })
      .finally(() => {
        if (inFlight.current === run) inFlight.current = null;
      });
    inFlight.current = run;
    return run;
  }, [api, shopId]);

  const value = useMemo<QuotesContextValue>(
    () => ({
      seller,
      mine: data.mine,
      nearby: data.nearby,
      nearbySample: data.sample,
      status: data.status,
      refresh,
      save: async draft => {
        const saved = await api.save(draft);
        log.info(
          'quotes',
          `${draft.id ? 'updated' : 'offered'} ${saved.qty} ${saved.unit} ${
            saved.item
          } at ₹${saved.price}`,
        );
        setData(d => ({ ...d, mine: upsert(d.mine, saved) }));
        return saved;
      },
      setStatus: async (id, status) => {
        const quote = data.mine.find(q => q.id === id);
        if (!quote) return;
        const saved = await api.save({ ...quote, status });
        log.info('quotes', `offer ${id} marked ${status}`);
        setData(d => ({ ...d, mine: upsert(d.mine, saved) }));
      },
      remove: async id => {
        await api.remove(id);
        log.info('quotes', `deleted offer ${id}`);
        setData(d => ({ ...d, mine: d.mine.filter(q => q.id !== id) }));
      },
    }),
    [seller, data, api, refresh],
  );

  return (
    <QuotesContext.Provider value={value}>{children}</QuotesContext.Provider>
  );
}

export function useQuotes(): QuotesContextValue {
  const value = useContext(QuotesContext);
  if (!value) throw new Error('useQuotes must be used inside <QuotesProvider>');
  return value;
}
