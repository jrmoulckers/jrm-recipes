import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { MAX_PANTRY_ITEMS, parseHaveParam } from '~/server/recipes/search';
import { IntlWrapper } from '~/test/intl';
import { CookWithInput } from './cook-with-input';

const navigation = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock('next/navigation', () => {
  const router = { replace: navigation.replace };
  return { useRouter: () => router, usePathname: () => '/recipes/cook-with' };
});

const pantry = [
  'spaghetti',
  'eggs',
  'parmesan',
  'pancetta',
  'salt',
  'pepper',
  'flour',
  'milk',
  'butter',
  'rice',
  'chicken',
  'spinach',
  'tomatoes',
  'onion',
  'garlic',
];
function input() {
  return screen.getByRole('textbox', { name: 'Add an ingredient you have' });
}
function enter(value: string, key = 'Enter') {
  fireEvent.change(input(), { target: { value } });
  fireEvent.keyDown(input(), { key });
}
function urlItems() {
  const href = navigation.replace.mock.lastCall![0] as string;
  return new URL(href, 'https://example.com').searchParams.get('have')?.split(',') ?? [];
}
function mount(initial: string[] = []) {
  return render(
    <IntlWrapper>
      <CookWithInput initial={initial} />
    </IntlWrapper>,
  );
}
beforeEach(() => navigation.replace.mockClear());
afterEach(cleanup);

describe('CookWithInput bounded drafts (#1179)', () => {
  it('retains the sixteenth ingredient without mutating a full pantry URL', () => {
    mount();
    expect(pantry).toHaveLength(MAX_PANTRY_ITEMS);
    enter(pantry.join(','));
    expect(urlItems()).toEqual(pantry);
    expect(input()).toHaveAccessibleDescription(/15 ingredients.*Remove an ingredient/i);
    expect(input()).not.toHaveAttribute('aria-invalid', 'true');
    navigation.replace.mockClear();
    enter('olive oil');
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(input()).toHaveValue('olive oil');
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    expect(input()).toHaveAccessibleDescription(/15 ingredients.*Remove an ingredient/i);
    fireEvent.keyDown(input(), { key: 'Enter' });
    fireEvent.blur(input());
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(input()).toHaveValue('olive oil');
    expect(screen.getAllByRole('button', { name: /^Remove / })).toHaveLength(15);
  });

  it('accepts only remaining capacity from a batch and preserves every unique rejected item', () => {
    mount(pantry.slice(0, 14));
    enter('GARLIC, olive oil, lemon, OLIVE OIL, EGGS');
    expect(urlItems()).toEqual(pantry.slice(0, 14).concat('GARLIC'));
    expect(parseHaveParam(urlItems())).toEqual(urlItems());
    expect(input()).toHaveValue('olive oil, lemon');
    navigation.replace.mockClear();
    fireEvent.blur(input());
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(input()).toHaveValue('olive oil, lemon');
  });

  it('supports comma, Enter, blur, case-insensitive duplicates and blank input below the limit', () => {
    mount();
    enter(' chicken ', ',');
    enter('CHICKEN, rice');
    fireEvent.change(input(), { target: { value: ' spinach ' } });
    fireEvent.blur(input());
    expect(urlItems()).toEqual(['chicken', 'rice', 'spinach']);
    expect(input()).toHaveValue('');
    navigation.replace.mockClear();
    enter(' , RICE, ');
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(input()).toHaveValue('');
    expect(input()).not.toHaveAttribute('aria-invalid', 'true');
  });

  it('allows removal then retry and Clear discards the retained draft and URL', () => {
    mount(pantry);
    enter('olive oil');
    fireEvent.click(screen.getByRole('button', { name: 'Remove garlic' }));
    expect(input()).toHaveValue('olive oil');
    expect(input()).not.toHaveAttribute('aria-invalid', 'true');
    fireEvent.keyDown(input(), { key: 'Enter' });
    expect(urlItems()).toEqual(pantry.slice(0, 14).concat('olive oil'));
    expect(input()).toHaveValue('');
    enter('lemon');
    fireEvent.click(screen.getByRole('button', { name: 'Clear' }));
    expect(urlItems()).toEqual([]);
    expect(input()).toHaveValue('');
    expect(input()).not.toHaveAttribute('aria-invalid', 'true');
    expect(screen.queryByRole('button', { name: /^Remove / })).not.toBeInTheDocument();
    enter('lemon');
    expect(urlItems()).toEqual(['lemon']);
  });

  it('retains overlong entries with feedback while accepting valid entries', () => {
    mount();
    const long = 'a'.repeat(61);
    enter(`${long}, rice`);
    expect(urlItems()).toEqual(['rice']);
    expect(input()).toHaveValue(long);
    expect(input()).toHaveAccessibleDescription(/60 characters/);
    expect(input()).toHaveAttribute('aria-invalid', 'true');
    enter('a'.repeat(60));
    expect(urlItems()).toHaveLength(2);
    expect(input()).toHaveValue('');
  });

  it('reflects external URL state and supports Backspace removal without losing a draft', () => {
    const { rerender } = mount(['rice']);
    enter('olive oil');
    fireEvent.change(input(), { target: { value: 'unsent' } });
    rerender(
      <IntlWrapper>
        <CookWithInput initial={['eggs']} />
      </IntlWrapper>,
    );
    expect(screen.getByRole('button', { name: 'Remove eggs' })).toBeInTheDocument();
    expect(input()).toHaveValue('unsent');
    enter('');
    fireEvent.keyDown(input(), { key: 'Backspace' });
    expect(urlItems()).toEqual([]);
  });
});
