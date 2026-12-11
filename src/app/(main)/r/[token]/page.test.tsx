import { createTranslator } from 'next-intl';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import { brand } from '~/config/brand';
import { SUPPORTED_LOCALES, type Locale } from '~/config/i18n';
import en from '~/messages/en.json';
import es from '~/messages/es.json';
import de from '~/messages/de.json';
import ar from '~/messages/ar.json';

const mocks = vi.hoisted(() => ({
  getRecipeByShareToken: vi.fn(),
  getTranslations: vi.fn(),
}));

vi.mock('next-intl/server', () => ({ getTranslations: mocks.getTranslations }));
vi.mock('~/server/recipes/queries', () => ({
  getRecipeByShareToken: mocks.getRecipeByShareToken,
}));
vi.mock('../../recipes/[cook]/[recipe]/page', () => ({ default: vi.fn() }));
vi.mock('~/components/i18n/route-messages', () => ({
  withRouteMessages: (page: unknown) => page,
}));

import { generateMetadata } from './page';

const catalogs = { en, es, de, ar };
const expected: Record<
  Locale,
  { missingTitle: string; missingDescription: string; prefix: string; fallback: string }
> = {
  en: {
    missingTitle: 'Shared recipe not found',
    missingDescription: `This shared recipe link is not available on ${brand.name}.`,
    prefix: 'Shared',
    fallback: `Open a private family recipe shared with you on ${brand.name}.`,
  },
  es: {
    missingTitle: 'Receta compartida no encontrada',
    missingDescription: `Este enlace a una receta compartida no está disponible en ${brand.name}.`,
    prefix: 'Compartida',
    fallback: `Abre una receta familiar privada compartida contigo en ${brand.name}.`,
  },
  de: {
    missingTitle: 'Geteiltes Rezept nicht gefunden',
    missingDescription: `Dieser Link zu einem geteilten Rezept ist auf ${brand.name} nicht verfügbar.`,
    prefix: 'Geteilt',
    fallback: `Öffne ein privates Familienrezept, das auf ${brand.name} mit dir geteilt wurde.`,
  },
  ar: {
    missingTitle: 'لم نعثر على الوصفة المشتركة',
    missingDescription: `رابط الوصفة المشتركة هذا غير متاح على ${brand.name}.`,
    prefix: 'وصفة مشتركة',
    fallback: `افتح وصفة عائلية خاصة تمت مشاركتها معك على ${brand.name}.`,
  },
};

const token = 'bug-1226-synthetic-share-token';
const title = "Oma's <Kuchen> · {brand} & وصفة";
const authoredDescription = "  Family's <notes> & {title}\nUnverändert.  ";
const params = () => Promise.resolve({ token });

beforeEach(() => {
  vi.resetAllMocks();
});

describe.each(SUPPORTED_LOCALES)('shared recipe metadata in %s (#1226)', (locale) => {
  beforeEach(() => {
    mocks.getTranslations.mockImplementation(async (namespace: string) => {
      expect(namespace).toBe('metadata');
      return createTranslator({ locale, messages: catalogs[locale], namespace: 'metadata' });
    });
  });

  it('localizes missing-recipe metadata through the route and keeps it private', async () => {
    mocks.getRecipeByShareToken.mockResolvedValue(null);

    await expect(generateMetadata({ params: params() })).resolves.toEqual({
      title: expected[locale].missingTitle,
      description: expected[locale].missingDescription,
      robots: { index: false, follow: false },
    });
    expect(mocks.getRecipeByShareToken).toHaveBeenCalledExactlyOnceWith(token);
    expect(mocks.getTranslations).toHaveBeenCalledExactlyOnceWith('metadata');
  });

  it('localizes the shared title without interpreting or translating authored values', async () => {
    mocks.getRecipeByShareToken.mockResolvedValue({ title, description: authoredDescription });

    await expect(generateMetadata({ params: params() })).resolves.toEqual({
      title: `${expected[locale].prefix} · ${title}`,
      description: authoredDescription,
      robots: { index: false, follow: false },
    });
    expect(mocks.getRecipeByShareToken).toHaveBeenCalledExactlyOnceWith(token);
  });

  it.each([null, undefined])(
    'localizes the %s-description fallback with the unchanged brand',
    async (description) => {
      mocks.getRecipeByShareToken.mockResolvedValue({ title, description });

      await expect(generateMetadata({ params: params() })).resolves.toEqual({
        title: `${expected[locale].prefix} · ${title}`,
        description: expected[locale].fallback,
        robots: { index: false, follow: false },
      });
    },
  );

  it('preserves an authored empty description rather than replacing it', async () => {
    mocks.getRecipeByShareToken.mockResolvedValue({ title, description: '' });

    expect(await generateMetadata({ params: params() })).toEqual({
      title: `${expected[locale].prefix} · ${title}`,
      description: '',
      robots: { index: false, follow: false },
    });
  });
});
