import { type Metadata } from 'next';
import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';

import { brand } from '~/config/brand';
import { getRecipeByShareToken } from '~/server/recipes/queries';
import { parseTokenParams, type TokenRouteParams } from '~/lib/route-params';
import RecipePage from '../../recipes/[cook]/[recipe]/page';
import { withRouteMessages } from '~/components/i18n/route-messages';

const sharedRecipeRobots = { index: false, follow: false };

// A share link is a private, unguessable URL (issue #204). It must never be
// indexed or followed by crawlers.
export async function generateMetadata({
  params,
}: {
  params: Promise<TokenRouteParams>;
}): Promise<Metadata> {
  const { token } = await parseTokenParams(params);
  const recipe = await getRecipeByShareToken(token);
  const t = await getTranslations('metadata');
  if (!recipe) {
    return {
      title: t('sharedRecipe.notFoundTitle'),
      description: t('sharedRecipe.notFoundDescription', { brand: brand.name }),
      robots: sharedRecipeRobots,
    };
  }

  return {
    title: t('sharedRecipe.title', { title: recipe.title }),
    description: recipe.description ?? t('sharedRecipe.description', { brand: brand.name }),
    robots: sharedRecipeRobots,
  };
}

/**
 * Share-token entry point for an `unlisted` recipe (issues #204/#207).
 *
 * This is the *only* anonymous path to an unlisted recipe: the token is resolved
 * server-side, and a disabled/rotated/unknown token 404s. On success we delegate
 * to the canonical recipe detail view, threading the token through so the loader
 * grants access and the share UI keeps handing out the token URL (not the slug).
 */
async function SharedRecipePage({ params }: { params: Promise<TokenRouteParams> }) {
  const { token } = await parseTokenParams(params);
  const recipe = await getRecipeByShareToken(token);
  if (!recipe) notFound();

  return (
    <RecipePage
      params={Promise.resolve({
        cook: recipe.author?.slug ?? 'unclaimed',
        recipe: recipe.author ? recipe.slug : recipe.id,
      })}
      shareToken={token}
    />
  );
}

export default withRouteMessages(SharedRecipePage);
