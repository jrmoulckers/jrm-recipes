import { type Metadata } from 'next';
import { notFound, permanentRedirect } from 'next/navigation';
import { getLocale } from 'next-intl/server';

import { getNamespacedRecipeForViewer } from '~/server/recipes/loaders';
import { toPrintRecipe } from '~/server/recipes/serialize';
import { PrintView } from '~/components/print/print-view';
import { UnitPrefsProvider } from '~/components/recipe/unit-prefs-context';
import { getUnitSettings } from '~/server/units/queries';
import { isDbConfigured } from '~/server/db';
import { toUnitPrefs, toCustomUnitDefs } from '~/lib/unit-prefs';
import { parseRecipeParams, type RecipeRouteParams } from '~/lib/route-params';
import { withRouteMessages } from '~/components/i18n/route-messages';
import { recipePrintPath } from '~/lib/recipe-path';

export async function generateMetadata({
  params,
}: {
  params: Promise<RecipeRouteParams>;
}): Promise<Metadata> {
  const { cook, recipe: recipeSegment } = await parseRecipeParams(params);
  const { recipe } = await getNamespacedRecipeForViewer(cook, recipeSegment);
  return {
    title: recipe ? `Print · ${recipe.title}` : 'Print recipe',
    robots: { index: false, follow: false },
  };
}

async function PrintPage({ params }: { params: Promise<RecipeRouteParams> }) {
  const { cook, recipe: recipeSegment } = await parseRecipeParams(params);
  const { user, recipe, disposition } = await getNamespacedRecipeForViewer(cook, recipeSegment);
  if (!recipe) notFound();
  if (disposition === 'alias') {
    permanentRedirect(
      recipePrintPath({
        id: recipe.id,
        slug: recipe.slug,
        cook: recipe.author?.slug,
        authorId: recipe.authorId,
      }),
    );
  }

  const unitSettings = user && isDbConfigured() ? await getUnitSettings(user.id) : null;
  const locale = await getLocale();
  const prefs = user ? toUnitPrefs(unitSettings?.preferences, locale) : undefined;
  const customs = user ? toCustomUnitDefs(unitSettings?.customUnits) : undefined;

  return (
    <UnitPrefsProvider prefs={prefs} customs={customs}>
      <PrintView recipe={toPrintRecipe(recipe)} />
    </UnitPrefsProvider>
  );
}

export default withRouteMessages(PrintPage);
