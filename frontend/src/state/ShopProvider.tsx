/**
 * Inventory for the Maal page.
 *
 * Live backend: loaded from GET /inventory, and loaded again whenever the voice
 * session reports a stock change (STOCK_UPDATED / BILL_SCANNED). The backend has
 * no write endpoint for inventory yet, so edits made on this page only last
 * until the next refresh.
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
  type ReactNode,
} from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import type { KeyValueStore } from '../auth/localAuthService';
import { useOptionalSession } from './SessionProvider';
import {
  SAMPLE_INVENTORY,
  inventoryFromSkus,
  inventoryReducer,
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

export function ShopProvider({ children, ownerId, storage = AsyncStorage }: Props) {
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

  // ---- live: the backend is the source of truth ----
  useEffect(() => {
    if (!live) return;
    let alive = true;
    live.rest
      .getInventory()
      .then(response => {
        if (alive) dispatch({ type: 'load', items: inventoryFromSkus(response.items) });
      })
      .catch(() => {}); // offline: keep what's on screen
    return () => {
      alive = false;
    };
  }, [live, stockVersion]);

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

  const value = useMemo<ShopContextValue>(
    () => ({
      inventory,
      addItem: item => dispatch({ type: 'add', item, id: newId() }),
      updateItem: (id, changes) => dispatch({ type: 'update', id, changes }),
      removeItem: id => dispatch({ type: 'remove', id }),
    }),
    [inventory],
  );
  return <ShopContext.Provider value={value}>{children}</ShopContext.Provider>;
}

export function useShop(): ShopContextValue {
  const value = useContext(ShopContext);
  if (!value) {
    throw new Error('useShop must be used inside <ShopProvider>');
  }
  return value;
}
