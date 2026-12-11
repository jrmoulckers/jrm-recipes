import type { UnitSystem } from './cook-state';
import { volumeClassForItem } from './food-units';
import {
  convertAmount,
  resolveDisplayMeasure,
  toSystemRange,
  toWeight,
  type CustomUnitDef,
  type UnitPrefs,
} from './units';

/** Resolve both ends onto the low end's unit, shared by detail and print. */
export function measureIngredientRange(
  q: number | null,
  qMax: number | null,
  unit: string | null,
  system: UnitSystem,
  item: string,
  prefs?: UnitPrefs,
  customs?: readonly CustomUnitDef[],
): { q: number | null; qMax: number | null; unit: string } {
  if (q == null) return { q: null, qMax: null, unit: unit ?? '' };
  if (system === 'original' || !unit) return { q, qMax, unit: unit ?? '' };
  if (system === 'grams') {
    const grams = toWeight(q, unit, item);
    if (grams == null) return { q, qMax, unit };
    const gramsMax = qMax != null ? toWeight(qMax, unit, item) : null;
    return { q: grams, qMax: gramsMax, unit: 'g' };
  }
  if (prefs) {
    const low = resolveDisplayMeasure(
      q,
      unit,
      {
        defaultSystem: system,
        volumeUnit: prefs.volumeUnit,
        massUnit: prefs.massUnit,
        temperatureUnit: prefs.temperatureUnit,
        autoConvert: true,
      },
      customs,
      volumeClassForItem(item),
    );
    if (!low) return { q, qMax, unit };
    const hi = qMax != null ? convertAmount(qMax, unit, low.unit, customs) : null;
    return {
      q: low.quantity,
      qMax: qMax != null ? (hi ?? qMax) : null,
      unit: low.unit,
    };
  }
  const range = toSystemRange(q, qMax, unit, system);
  return range
    ? { q: range.quantity, qMax: range.quantityMax, unit: range.unit }
    : { q, qMax, unit };
}
