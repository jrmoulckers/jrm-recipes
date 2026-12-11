import { measureIngredientRange } from '~/lib/ingredient-measure';
import type { RecipeCookingSelection } from '~/lib/recipe-cooking-selection';
import { scaleQuantity, type CustomUnitDef, type UnitPrefs } from '~/lib/units';
import type { PrintRecipe } from './types';

/** Always derive from the authored DTO; selection never changes export data. */
export function selectedPrintRecipe(
  recipe: PrintRecipe,
  selection: RecipeCookingSelection,
  prefs?: UnitPrefs,
  customs?: readonly CustomUnitDef[],
): PrintRecipe {
  if (selection.servings == null && selection.system == null) return recipe;

  const selectedServings =
    recipe.servings != null && Number.isFinite(recipe.servings) && recipe.servings > 0
      ? selection.servings
      : undefined;
  const factor =
    selectedServings != null && recipe.servings != null ? selectedServings / recipe.servings : 1;
  const system = selection.system ?? (prefs?.autoConvert ? prefs.defaultSystem : 'original');

  return {
    ...recipe,
    servings: selectedServings ?? recipe.servings,
    ingredients: recipe.ingredients.map((ingredient) => {
      const measure = measureIngredientRange(
        scaleQuantity(ingredient.quantity, factor),
        scaleQuantity(ingredient.quantityMax, factor),
        ingredient.unit,
        system,
        ingredient.item,
        prefs,
        customs,
      );
      return {
        ...ingredient,
        quantity: measure.q,
        quantityMax: measure.qMax,
        unit: ingredient.unit == null && !measure.unit ? null : measure.unit,
      };
    }),
  };
}
