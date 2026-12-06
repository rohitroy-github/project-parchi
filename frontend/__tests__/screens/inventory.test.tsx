import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import type { KeyValueStore } from '../../src/auth/localAuthService';
import { setLanguage } from '../../src/i18n';
import { InventoryScreen } from '../../src/screens/inventory/InventoryScreen';
import { ShopProvider } from '../../src/state/ShopProvider';
import { SAMPLE_INVENTORY } from '../../src/state/shop';

function memoryStore(initial: Record<string, string> = {}) {
  const data = new Map(Object.entries(initial));
  const store: KeyValueStore & { data: Map<string, string> } = {
    data,
    getItem: async k => data.get(k) ?? null,
    setItem: async (k, v) => {
      data.set(k, v);
    },
    removeItem: async k => {
      data.delete(k);
    },
  };
  return store;
}

async function renderInventory(store = memoryStore()) {
  await render(
    <ShopProvider ownerId="u1" storage={store}>
      <InventoryScreen onOpenMenu={() => {}} />
    </ShopProvider>,
  );
  await act(async () => {}); // let the saved list load
  return store;
}

const KEY = 'parchi.inventory.v1.u1';

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('shows the stock as a list with low items marked', async () => {
  await renderInventory();
  expect(screen.getByRole('header', { name: 'Inventory' })).toBeTruthy();
  expect(screen.getAllByText(`${SAMPLE_INVENTORY.length} cheezein`).length).toBeGreaterThan(0);
  expect(screen.getByText('Naam')).toBeTruthy();
  expect(screen.getByText('Matra')).toBeTruthy();

  const rice = screen.getByTestId('inventory-row-rice');
  expect(within(rice).getByText('Chawal / Rice')).toBeTruthy();
  expect(screen.getByTestId('inventory-qty-rice')).toHaveTextContent('120');
  expect(within(rice).getByText('kg')).toBeTruthy(); // unit sits under the number
  expect(within(rice).queryByText('Kam hai')).toBeNull();
  expect(within(screen.getByTestId('inventory-row-atta')).getByText('Kam hai')).toBeTruthy();
  expect(screen.getByText('2 kam hai')).toBeTruthy();
});

test('change an item: + / −, unit picker, save', async () => {
  const store = await renderInventory();
  await fireEvent.press(screen.getByTestId('inventory-row-rice'));
  expect(screen.getByRole('header', { name: 'Item badlo' })).toBeTruthy();
  expect(screen.getByTestId('item-name').props.value).toBe('Chawal / Rice');
  expect(screen.getByTestId('item-qty-value')).toHaveTextContent('120 kg');

  await fireEvent.press(screen.getByTestId('item-qty-more'));
  await fireEvent.press(screen.getByTestId('item-qty-more'));
  await fireEvent.press(screen.getByTestId('item-qty-less'));
  expect(screen.getByTestId('item-qty-value')).toHaveTextContent('121 kg');

  // The slider is an adjustable control for screen readers.
  const slider = screen.getByTestId('item-qty-slider');
  expect(slider.props.accessibilityRole).toBe('adjustable');
  await fireEvent(slider, 'accessibilityAction', { nativeEvent: { actionName: 'increment' } });
  expect(screen.getByTestId('item-qty-value')).toHaveTextContent('122 kg');

  await fireEvent.press(screen.getByRole('radio', { name: 'packet' }));
  expect(screen.getByRole('radio', { name: 'packet' }).props.accessibilityState).toMatchObject({
    checked: true,
  });
  await fireEvent.press(screen.getByTestId('item-save'));

  const rice = screen.getByTestId('inventory-row-rice');
  expect(screen.getByTestId('inventory-qty-rice')).toHaveTextContent('122');
  expect(within(rice).getByText('packet')).toBeTruthy();
  const saved = JSON.parse(store.data.get(KEY) ?? '[]');
  expect(saved.find((i: { id: string }) => i.id === 'rice')).toMatchObject({
    qty: 122,
    unit: 'packet',
  });
});

test('add a new item; a name is required', async () => {
  await renderInventory();
  await fireEvent.press(screen.getByTestId('inventory-add'));
  expect(screen.getByRole('header', { name: 'Naya item' })).toBeTruthy();
  await fireEvent.press(screen.getByTestId('item-save'));
  expect(screen.getByText('Item ka naam likhiye')).toBeTruthy();

  await fireEvent.changeText(screen.getByTestId('item-name'), 'Besan');
  for (let i = 0; i < 5; i++) await fireEvent.press(screen.getByTestId('item-qty-more'));
  await fireEvent.press(screen.getByTestId('item-save'));

  expect(screen.getByText('Besan')).toBeTruthy();
  expect(screen.getAllByText(`${SAMPLE_INVENTORY.length + 1} cheezein`).length).toBeGreaterThan(0);
});

test('delete asks once more, then removes', async () => {
  await renderInventory();
  await fireEvent.press(screen.getByTestId('inventory-row-sooji'));
  await fireEvent.press(screen.getByTestId('item-delete'));
  expect(screen.getByText('Sooji hata dein?')).toBeTruthy();
  await fireEvent.press(screen.getByTestId('item-delete-confirm'));
  expect(screen.queryByTestId('inventory-row-sooji')).toBeNull();
});

test('a saved list replaces the sample list', async () => {
  const store = memoryStore({
    [KEY]: JSON.stringify([{ id: 'x', name: 'Poha', qty: 9, unit: 'kg', lowAt: 2 }]),
  });
  await renderInventory(store);
  expect(screen.getByText('Poha')).toBeTruthy();
  expect(screen.queryByTestId('inventory-row-rice')).toBeNull();
});
