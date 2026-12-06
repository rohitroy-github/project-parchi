import React from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react-native';
import { setLanguage } from '../../src/i18n';
import { OrderDetailScreen } from '../../src/screens/orders/OrderDetailScreen';
import { OrdersScreen } from '../../src/screens/orders/OrdersScreen';
import { sampleOrders } from '../../src/state/shop';

const orders = sampleOrders(new Date('2026-12-05T12:00:00'));

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

test('lists orders with id, date, supplier, total and status', async () => {
  const opened: string[] = [];
  await render(
    <OrdersScreen orders={orders} onOpenMenu={() => {}} onOpenOrder={id => opened.push(id)} />,
  );
  const row = screen.getByTestId('order-row-PO-1045');
  expect(within(row).getByText('PO-1045')).toBeTruthy();
  expect(within(row).getByText(/^4 Dec 2026/)).toBeTruthy();
  expect(within(row).getByText('Mishra Traders')).toBeTruthy();
  expect(within(row).getByText('2 cheezein')).toBeTruthy();
  expect(within(row).getByText('₹13,800')).toBeTruthy();
  expect(within(row).getByText('Bheja gaya')).toBeTruthy();
  expect(screen.getByTestId('order-row-PO-1044')).toBeTruthy();

  await fireEvent.press(row);
  expect(opened).toEqual(['PO-1045']);
});

test('one order shows what was ordered and the total', async () => {
  const back = jest.fn();
  await render(<OrderDetailScreen order={orders[0]} onBack={back} />);
  expect(screen.getByRole('header', { name: 'Order PO-1045' })).toBeTruthy();
  expect(screen.getByText('Mishra Traders')).toBeTruthy();

  const rice = screen.getByTestId('order-line-0');
  expect(within(rice).getByText('Chawal / Rice')).toBeTruthy();
  expect(within(rice).getByText('200 kg')).toBeTruthy();
  expect(within(rice).getByText(/₹58\/kg$/)).toBeTruthy();
  expect(within(rice).getByText('₹11,600')).toBeTruthy();
  const sooji = screen.getByTestId('order-line-1');
  expect(within(sooji).getByText('50 kg')).toBeTruthy();
  expect(within(sooji).getByText('Sooji')).toBeTruthy();
  expect(screen.getByTestId('order-total')).toHaveTextContent('₹13,800');

  await fireEvent.press(screen.getByTestId('go-back'));
  expect(back).toHaveBeenCalled();
});

test('dates follow the language', async () => {
  await act(async () => {
    await setLanguage('hi');
  });
  await render(<OrdersScreen orders={orders} onOpenMenu={() => {}} onOpenOrder={() => {}} />);
  expect(screen.getByText(/4 दिस॰ 2026/)).toBeTruthy();
});
