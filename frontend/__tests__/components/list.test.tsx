import React from 'react';
import { StyleSheet } from 'react-native';
import { act, fireEvent, render, screen } from '@testing-library/react-native';
import { setLanguage } from '../../src/i18n';
import { NotebookRow } from '../../src/components/NotebookRow';
import { StatCard } from '../../src/components/StatCard';
import { AlertCard } from '../../src/components/AlertCard';
import { STATUS_KINDS, StatusPill } from '../../src/components/StatusPill';
import { SuggestionChip } from '../../src/components/SuggestionChip';
import { colors, radius, touch, type } from '../../src/theme';

const styleOf = (el: { props: { style?: unknown } }) =>
  StyleSheet.flatten(el.props.style as never) ?? {};

afterEach(async () => {
  await act(async () => {
    await setLanguage('hinglish');
  });
});

describe('StatusPill', () => {
  test.each(STATUS_KINDS)(
    '%s always shows a word, not just a colour',
    async kind => {
      await render(<StatusPill kind={kind} />);
      const pill = screen.getByTestId(`status-${kind}`);
      expect(pill).toHaveTextContent(/[A-Za-z]{3,}/);
    },
  );

  test('uses the DESIGN §9 words', async () => {
    await render(
      <>
        <StatusPill kind="sent" />
        <StatusPill kind="delivered" />
        <StatusPill kind="pending" />
        <StatusPill kind="low" />
      </>,
    );
    expect(screen.getByText('Bheja gaya')).toBeTruthy();
    expect(screen.getByText('Maal aa gaya')).toBeTruthy();
    expect(screen.getByText('Ruka hua')).toBeTruthy();
    expect(screen.getByText('Kam hai')).toBeTruthy();
  });

  test('follows the UI language', async () => {
    await act(async () => {
      await setLanguage('hi');
    });
    await render(<StatusPill kind="sent" />);
    expect(screen.getByText('भेजा गया')).toBeTruthy();
  });
});

describe('NotebookRow', () => {
  test('title left, big tabular figure right, rule line under', async () => {
    await render(
      <NotebookRow title="Aashirvaad Atta 5 kg" figure="6 packet" />,
    );
    expect(screen.getByText('Aashirvaad Atta 5 kg')).toBeTruthy();
    const figure = screen.getByText('6 packet');
    expect(styleOf(figure).fontVariant).toContain('tabular-nums');
    expect(styleOf(figure).fontSize).toBeGreaterThanOrEqual(
      type.heading.fontSize,
    );
    expect(styleOf(screen.getByTestId('notebook-row')).borderBottomColor).toBe(
      colors.rule,
    );
  });

  test('status shows a dot and a word', async () => {
    await render(
      <NotebookRow title="Atta" figure="4 packet" status={{ kind: 'low' }} />,
    );
    expect(screen.getByText('Kam hai')).toBeTruthy();
    expect(styleOf(screen.getByTestId('status-dot')).backgroundColor).toBe(
      colors.danger,
    );
  });

  test('row press and the small action are separate buttons', async () => {
    const onPress = jest.fn();
    const onOrder = jest.fn();
    await render(
      <NotebookRow
        title="Atta"
        figure="4 packet"
        status={{ kind: 'low' }}
        onPress={onPress}
        action={{ label: 'Order', icon: 'local-shipping', onPress: onOrder }}
      />,
    );
    const row = screen.getByRole('button', { name: /Atta.*4 packet.*Kam hai/ });
    const action = screen.getByRole('button', { name: 'Order' });
    expect(styleOf(row).minHeight).toBeGreaterThanOrEqual(touch.min);
    expect(styleOf(action).minHeight).toBeGreaterThanOrEqual(touch.min);

    await fireEvent.press(action);
    expect(onOrder).toHaveBeenCalledTimes(1);
    expect(onPress).not.toHaveBeenCalled();

    await fireEvent.press(row);
    expect(onPress).toHaveBeenCalledTimes(1);
  });

  test('without onPress the row is not a button', async () => {
    await render(
      <NotebookRow title="Sharma ji" figure="₹650" subtitle="5 din se" />,
    );
    expect(screen.queryByRole('button')).toBeNull();
    expect(screen.getByText('5 din se')).toBeTruthy();
  });
});

describe('StatCard', () => {
  test('label and display-size value, read together', async () => {
    await render(<StatCard label="Aaj ki bikri" value="₹4,250" />);
    const value = screen.getByText('₹4,250');
    expect(styleOf(value).fontSize).toBe(type.display.fontSize);
    expect(styleOf(value).fontVariant).toContain('tabular-nums');
    expect(screen.getByLabelText('Aaj ki bikri: ₹4,250')).toBeTruthy();
  });

  test('long figures step down to title size instead of being cut off', async () => {
    await render(<StatCard label="Udhaar baaki" value="₹1,25,000" />);
    expect(styleOf(screen.getByText('₹1,25,000')).fontSize).toBe(
      type.title.fontSize,
    );
  });
});

describe('AlertCard', () => {
  test('one sentence, one action, warning colours', async () => {
    const onAction = jest.fn();
    await render(
      <AlertCard
        text="Atta 5 kg — 3 din mein khatam"
        actionLabel="Order karo"
        onAction={onAction}
      />,
    );
    expect(screen.getByText('Atta 5 kg — 3 din mein khatam')).toBeTruthy();
    expect(styleOf(screen.getByTestId('alert-card')).backgroundColor).toBe(
      colors.warningBg,
    );
    expect(screen.getAllByRole('button')).toHaveLength(1);
    await fireEvent.press(screen.getByRole('button', { name: 'Order karo' }));
    expect(onAction).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('link')).toBeNull();
  });

  test('"N aur" link when there are more alerts', async () => {
    const onMore = jest.fn();
    await render(
      <AlertCard
        text="Doodh khatam"
        actionLabel="Order karo"
        onAction={() => {}}
        moreCount={2}
        onMore={onMore}
      />,
    );
    const link = screen.getByRole('link', { name: '2 aur' });
    expect(styleOf(link).minHeight).toBeGreaterThanOrEqual(touch.min);
    await fireEvent.press(link);
    expect(onMore).toHaveBeenCalledTimes(1);
  });

  test('danger tone uses a danger border', async () => {
    await render(
      <AlertCard
        text="Cheeni khatam"
        tone="danger"
        actionLabel="Order karo"
        onAction={() => {}}
      />,
    );
    expect(styleOf(screen.getByTestId('alert-card')).borderColor).toBe(
      colors.danger,
    );
  });
});

describe('SuggestionChip', () => {
  test('rounded card row with a hairline border and a readable label', async () => {
    const onPress = jest.fn();
    await render(
      <SuggestionChip label="Atta kitna bacha hai?" onPress={onPress} />,
    );
    const chip = screen.getByRole('button', { name: 'Atta kitna bacha hai?' });
    let box: typeof chip = chip;
    while (!('minHeight' in styleOf(box)) && box.children[0]) {
      box = box.children[0] as typeof chip;
    }
    const s = styleOf(box);
    expect(s.borderRadius).toBe(radius.bubble);
    expect(s.backgroundColor).toBe(colors.card);
    expect(s.borderColor).toBe(colors.hairline);
    expect(s.minHeight).toBeGreaterThanOrEqual(touch.min);
    expect(styleOf(screen.getByText('Atta kitna bacha hai?')).fontSize).toBe(
      16,
    );
    await fireEvent.press(chip);
    expect(onPress).toHaveBeenCalledTimes(1);
  });
});
