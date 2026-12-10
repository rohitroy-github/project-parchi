/**
 * Inventory for the Maal page.
 *
 * Live backend: loaded from GET /inventory, and loaded again whenever the voice
 * session reports a stock change (STOCK_UPDATED / BILL_SCANNED). Add / change /
 * delete show at once and are saved with POST / PUT / DELETE /inventory; the
 * list is then reloaded, so a failed save puts back what the server has.
 * Mock backend (or no session): saved on the phone per account, starting from
 * the sample list; every add / change / delete is saved at once.
 */
import React, {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { KeyValueStore } from '../auth/localAuthService';
import { log } from '../log';
import { useOptionalSession } from './SessionProvider';
import {
  SAMPLE_INVENTORY,
  inventoryFromSkus,
  inventoryReducer,
  skuFields,
  type InventoryItem,
} from './shop';

interface ShopContextValue {
  inventory: InventoryItem[];
  addItem(item: Omit<InventoryItem, 'id'>): void;
  updateItem(id: string, changes: Partial<Omit<InventoryItem, 'id'>>): void;
  removeItem(id: string): void;
}

const ShopContext = createContext<ShopContextValue | null>(null);

type Props = {
  children: ReactNode;
  /** Whose inventory this is (the signed-in uid). */
  ownerId: string;
  /** Tests inject a store; the app uses AsyncStorage. */
  storage?: KeyValueStore;
};

const newId = () =>
  `item_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 7)}`;

export function ShopProvider({
  children,
  ownerId,
  storage = AsyncStorage,
}: Props) {
  const session = useOptionalSession();
  const live = session?.backend.mode === 'live' ? session.backend : null;
  const stockVersion = session?.state.stockVersion ?? 0;

  const key = `parchi.inventory.v1.${ownerId}`;
  const [inventory, dispatch] = useReducer(
    inventoryReducer,
    live ? [] : SAMPLE_INVENTORY,
  );
  // Don't save until the saved list has been read, or the sample list would overwrite it.
  const loaded = useRef(false);
  // Bumped after every save to the backend, to reload the server's list.
  const [reloads, setReloads] = useState(0);
  const reload = () => setReloads(n => n + 1);

  // ---- live: the backend is the source of truth ----
  useEffect(() => {
    if (!live) return;
    let alive = true;
    live.rest
      .getInventory()
      .then(response => {
        if (alive)
          dispatch({ type: 'load', items: inventoryFromSkus(response.items) });
      })
      // Offline or server error: keep what's on screen, but say why.
      .catch(error => {
        log.error('stock', 'could not load inventory from the server', error);
      });
    return () => {
      alive = false;
    };
  }, [live, stockVersion, reloads]);

  // ---- mock: saved on the phone ----
  useEffect(() => {
    if (live) return;
    let alive = true;
    loaded.current = false;
    storage
      .getItem(key)
      .then(raw => {
        if (!alive) return;
        if (raw) {
          const items = JSON.parse(raw) as InventoryItem[];
          if (Array.isArray(items)) dispatch({ type: 'load', items });
        }
      })
      .catch(() => {}) // unreadable: keep the sample list
      .finally(() => {
        if (alive) loaded.current = true;
      });
    return () => {
      alive = false;
    };
  }, [key, storage, live]);

  useEffect(() => {
    if (live || !loaded.current) return;
    storage.setItem(key, JSON.stringify(inventory)).catch(() => {});
  }, [inventory, key, storage, live]);

  const value = useMemo<ShopContextValue>(() => {
    /**
     * Run a backend write, then reload the list whether it worked or not.
     * A failed write is logged, since the reload quietly puts back what the
     * server has (an added item vanishes, a change is undone).
     */
    const save = (what: string, write: () => Promise<unknown>) => {
      write()
        .then(() => log.info('stock', `saved (${what})`))
        .catch(error => {
          log.error('stock', `could not save to the server (${what})`, error);
        })
        .finally(reload);
    };
    return {
      inventory,
      addItem: item => {
        dispatch({ type: 'add', item, id: newId() });
        if (live) {
          save(`add "${item.name}"`, () =>
            live.rest.createSku(skuFields(item)),
          );
        }
      },
      updateItem: (id, changes) => {
        const action = { type: 'update', id, changes } as const;
        dispatch(action);
        const next = inventoryReducer(inventory, action).find(i => i.id === id);
        if (live && next) {
          save(`change "${next.name}"`, () =>
            live.rest.updateSku(id, skuFields(next)),
          );
        }
      },
      removeItem: id => {
        dispatch({ type: 'remove', id });
        if (live) save(`delete ${id}`, () => live.rest.deleteSku(id));
      },
    };
  }, [inventory, live]);
  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop(): ShopContextValue {
  const value = useContext(ShopContext);
  if (!value) {
    throw new Error('useShop must be used inside <ShopProvider>');
  }
  return value;
}
