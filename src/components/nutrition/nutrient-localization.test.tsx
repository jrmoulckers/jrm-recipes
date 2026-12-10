import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { createTranslator } from 'next-intl';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { Locale } from '~/config/i18n';
import { namespacesForPathname, pickMessages } from '~/i18n/messages';
import { NUTRIENT_REGISTRY } from '~/lib/nutrients';
import { type Nutrition, nutritionFlags } from '~/lib/nutrition';
import { type MemberNutritionAdherence } from '~/lib/nutrition-adherence';
import { type NutritionRollUp } from '~/lib/nutrition-rollup';
import { compareToTargets } from '~/lib/nutrition-targets';
import enMessages from '~/messages/en.json';
import esMessages from '~/messages/es.json';
import deMessages from '~/messages/de.json';
import arMessages from '~/messages/ar.json';
import { NutritionPanel } from '~/components/recipe/nutrition-panel';
import { IntlWrapper } from '~/test/intl';
import { NutritionRollUpCard } from './nutrition-rollup-card';

let serverLocale: Locale = 'en';
let serverMessages = enMessages;

vi.mock('next-intl/server', () => ({
  getLocale: async () => serverLocale,
  getTranslations: async (namespace: 'nutritionRollup' | 'recipeEditor.nutrition') =>
    createTranslator({ locale: serverLocale, messages: serverMessages, namespace }),
}));

afterEach(cleanup);

const locales = [
  { locale: 'en', messages: enMessages },
  { locale: 'es', messages: esMessages },
  { locale: 'de', messages: deMessages },
  { locale: 'ar', messages: arMessages },
] as const;

const nutrition: Nutrition = {
  calories: 501,
  fatGrams: 12.34,
  saturatedFatGrams: 4.56,
  sodiumMg: 1380,
  carbsGrams: 44.44,
  fiberGrams: 7.89,
  sugarGrams: 0.5,
  proteinGrams: 20.25,
};

const keys = [
  'calories',
  'fatGrams',
  'saturatedFatGrams',
  'sodiumMg',
  'carbsGrams',
  'fiberGrams',
  'sugarGrams',
  'proteinGrams',
] as const;

const servingValues = [
  '501 kcal',
  '12.3 g',
  '4.6 g',
  '1,380 mg',
  '44.4 g',
  '7.9 g',
  '0.5 g',
  '20.3 g',
];
const wholeValues = [
  '2,004 kcal',
  '49.4 g',
  '18.2 g',
  '5,520 mg',
  '177.8 g',
  '31.6 g',
  '2 g',
  '81 g',
];

function rowValues(list: HTMLDListElement) {
  return [...list.querySelectorAll('dd')].map((node) => node.textContent!.replace(/\s+/g, ''));
}

function expectRows(list: HTMLDListElement, labels: readonly string[], values: readonly string[]) {
  expect([...list.querySelectorAll('dt')].map((node) => node.textContent)).toEqual(labels);
  expect(rowValues(list)).toEqual(values.map((value) => value.replace(/\s+/g, '')));
}

function rollUp(total: Nutrition): NutritionRollUp {
  return {
    total,
    servings: 4,
    mealCount: 1,
    countedMeals: 1,
    confidence: 1,
    missingMeals: [],
    unresolved: [],
    sources: { manual: 1, graph: 0, estimate: 0, none: 0 },
  };
}

function adherence(total: Nutrition): MemberNutritionAdherence[] {
  return [
    {
      profileId: 'member',
      name: 'Family member',
      segments: [
        {
          startDate: '2026-11-01',
          endDate: '2026-11-01',
          dayCount: 1,
          target: {
            id: 'target',
            profileId: 'member',
            effectiveFrom: '2026-11-01',
            targets: total,
          },
          rollUp: rollUp(total),
          comparisons: compareToTargets(total, total),
        },
      ],
    },
  ];
}

describe.each(locales)(
  'nutrient display localization in $locale (#1196)',
  ({ locale, messages }) => {
    it.each(['/r/shared-recipe', '/recipes/family/dinner', '/recipes/family/dinner/cook'])(
      'ships nutrient names in the actual client catalog for %s',
      (pathname) => {
        const namespaces = namespacesForPathname(pathname);
        expect(namespaces).not.toBeNull();
        const { container } = render(
          <IntlWrapper locale={locale} messages={pickMessages(messages, namespaces)}>
            <NutritionPanel nutrition={nutrition} servings={4} />
          </IntlWrapper>,
        );
        expectRows(
          container.querySelector('dl')!,
          keys.map((key) => messages.recipeEditor.nutrition[key]),
          servingValues,
        );
      },
    );

    it('covers every registry key in both recipe bases without changing values or per-serving flags', () => {
      expect(NUTRIENT_REGISTRY.map((nutrient) => nutrient.nutritionKey)).toEqual(keys);
      const original = structuredClone(nutrition);
      const originalFlags = nutritionFlags(nutrition);
      const t = createTranslator({ locale, messages, namespace: 'nutritionPanel' });
      const labels = keys.map((key) => messages.recipeEditor.nutrition[key]);
      const { container } = render(
        <IntlWrapper locale={locale} messages={messages}>
          <NutritionPanel nutrition={nutrition} servings={4} />
        </IntlWrapper>,
      );
      const list = container.querySelector('dl')!;
      const flags = screen.getByRole('list', { name: messages.nutritionPanel.flagsAria });
      const qualifier = screen.getByText(messages.nutritionPanel.flagsAria, { exact: true });
      const expectedFlags = [
        t('flag', {
          level: t('level.high'),
          nutrient: messages.recipeEditor.nutrition.sodiumMg,
          percent: 60,
        }),
        t('flag', {
          level: t('level.low'),
          nutrient: messages.recipeEditor.nutrition.sugarGrams,
          percent: 1,
        }),
      ];

      expectRows(list, labels, servingValues);
      expect(qualifier).toBeVisible();
      expect([...flags.querySelectorAll('li')].map((node) => node.textContent)).toEqual(
        expectedFlags,
      );
      fireEvent.click(
        screen.getByRole('button', { name: messages.nutritionPanel.wholeRecipe, exact: true }),
      );
      expectRows(list, labels, wholeValues);
      expect(qualifier).toBeVisible();
      expect([...flags.querySelectorAll('li')].map((node) => node.textContent)).toEqual(
        expectedFlags,
      );
      fireEvent.click(
        screen.getByRole('button', { name: messages.nutritionPanel.perServing, exact: true }),
      );
      expectRows(list, labels, servingValues);
      expect(nutrition).toEqual(original);
      expect(nutritionFlags(nutrition)).toEqual(originalFlags);
    });

    it('omits missing rows and absent flags, but retains zero-valued nutrients', () => {
      const { container } = render(
        <IntlWrapper locale={locale} messages={messages}>
          <NutritionPanel
            nutrition={{ calories: 0, saturatedFatGrams: 4.56, sodiumMg: null }}
            servings={4}
          />
        </IntlWrapper>,
      );
      expectRows(
        container.querySelector('dl')!,
        [
          messages.recipeEditor.nutrition.calories,
          messages.recipeEditor.nutrition.saturatedFatGrams,
        ],
        ['0 kcal', '4.6 g'],
      );
      expect(
        screen.queryByRole('list', { name: messages.nutritionPanel.flagsAria }),
      ).not.toBeInTheDocument();
      fireEvent.click(
        screen.getByRole('button', { name: messages.nutritionPanel.wholeRecipe, exact: true }),
      );
      expectRows(
        container.querySelector('dl')!,
        [
          messages.recipeEditor.nutrition.calories,
          messages.recipeEditor.nutrition.saturatedFatGrams,
        ],
        ['0 kcal', '18.2 g'],
      );
    });

    it('renders nothing for a record with no captured nutrients', () => {
      const { container } = render(
        <IntlWrapper locale={locale} messages={messages}>
          <NutritionPanel nutrition={{ calories: null }} servings={4} />
        </IntlWrapper>,
      );
      expect(container).toBeEmptyDOMElement();
    });

    it('localizes roll-up and adherence rows while preserving totals, averages, and comparisons', async () => {
      serverLocale = locale;
      serverMessages = messages;
      const total = rollUp(nutrition);
      const progress = adherence(nutrition);
      const original = structuredClone({ total, progress });
      const { container } = render(
        await NutritionRollUpCard({
          rollUp: total,
          title: 'Family nutrition',
          perLabel: 'per day',
          perParts: 2,
          adherence: progress,
        }),
      );
      const lists = container.querySelectorAll('dl');
      expect(lists).toHaveLength(2);
      const labels = keys.map((key) => messages.recipeEditor.nutrition[key]);
      expectRows(lists[0]!, labels, [
        '501 kcal251 kcal per day',
        '12.3 g6.2 g per day',
        '4.6 g2.3 g per day',
        '1,380 mg690 mg per day',
        '44.4 g22.2 g per day',
        '7.9 g3.9 g per day',
        '0.5 g0.3 g per day',
        '20.3 g10.1 g per day',
      ]);
      expectRows(
        lists[1]!,
        labels,
        servingValues.map((value) => {
          const [amount, unit] = value.split(' ');
          return `100%${amount} / ${amount} ${unit}`;
        }),
      );
      expect({ total, progress }).toEqual(original);
    });

    it('does not invent missing nutrients in sparse roll-up or adherence rows', async () => {
      serverLocale = locale;
      serverMessages = messages;
      const sparse = { saturatedFatGrams: 0, proteinGrams: 20.25 };
      const { container } = render(
        await NutritionRollUpCard({
          rollUp: rollUp(sparse),
          title: 'Family nutrition',
          adherence: adherence(sparse),
        }),
      );
      const lists = container.querySelectorAll('dl');
      expect(lists).toHaveLength(2);
      expectRows(
        lists[0]!,
        [
          messages.recipeEditor.nutrition.saturatedFatGrams,
          messages.recipeEditor.nutrition.proteinGrams,
        ],
        ['0 g', '20.3 g'],
      );
      expectRows(lists[1]!, [messages.recipeEditor.nutrition.proteinGrams], ['100%20.3 / 20.3 g']);
    });
  },
);

it('preserves German noun capitalization in dietary flags (#1196)', () => {
  render(
    <IntlWrapper locale="de" messages={deMessages}>
      <NutritionPanel nutrition={nutrition} servings={4} />
    </IntlWrapper>,
  );
  const flags = screen.getByRole('list', { name: deMessages.nutritionPanel.flagsAria });
  expect(within(flags).getByText('Hoch Natrium · 60% TB')).toBeInTheDocument();
  expect(within(flags).getByText('Niedrig Zucker gesamt · 1% TB')).toBeInTheDocument();
});
