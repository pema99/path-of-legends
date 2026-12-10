import type { ChampionKit } from '../../engine/types';
import { tahmKench } from './tahmKench';

/** Champions with a full kit module (selectable as "my champion"). */
export const kits: Record<string, ChampionKit> = {
  TahmKench: tahmKench,
};
