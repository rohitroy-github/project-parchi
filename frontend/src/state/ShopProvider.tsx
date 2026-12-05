/**
 * Inventory for the Maal page, saved on the phone per account. Starts from the
 * sample list the first time; every add / change / delete is saved at once.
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
import {
  SAMPLE_INVENTORY,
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
  const key = `parchi.inventory.v1.${ownerId}`;
  const [inventory, dispatch] = useReducer(inventoryReducer, SAMPLE_INVENTORY);
  // Don't save until the saved list has been read, or the sample list would overwrite it.
  const loaded = useRef(false);

  useEffect(() => {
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
  }, [key, storage]);

  useEffect(() => {
    if (!loaded.current) return;
    storage.setItem(key, JSON.stringify(inventory)).catch(() => {});
  }, [inventory, key, storage]);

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
