/**
 * Every kit's base cooldowns match Data Dragon (which agrees with the wiki; the game data's
 * base cooldown field is sometimes superseded and can't be trusted for cooldowns).
 * Exceptions are listed with the reason the kit models them differently.
 */
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AbilitySlot } from '../../engine/types';
import { kits } from './index';

const EXCEPTIONS: Record<string, string> = {
  'Amumu.Q': 'charges: the kit models the charge recharge time',
  'Aphelios.Q': 'per-weapon cooldowns',
  'Ashe.Q': 'the kit reports the time to rebuild Focus stacks',
  'AurelionSol.Q': 'channel: cooldown starts after the channel',
  'Azir.W': 'charges: soldier recharge time',
  'Bard.W': 'charges: shrine recharge time',
  'Belveth.Q': 'four per-direction cooldowns approximated as one',
  'Caitlyn.W': 'charges: trap recharge time',
  'Corki.R': 'charges: missile recharge time',
  'Gangplank.E': 'charges: keg recharge',
  'Heimerdinger.Q': 'charges: turret kits',
  'Ivern.W': 'charges: brush recharge',
  'Rengar.Q': 'charges: one-charge recharge time (Data Dragon 0.25 s is between charges)',
  'Rengar.W': 'charges: one-charge recharge time',
  'Rengar.E': 'charges: one-charge recharge time',
  'Rumble.E': 'charges: 6 s recharge (Data Dragon 0.5 s is between charges)',
  'Shyvana.R': 'Fury-gated: the kit reports the time to refill Fury',
  'Nilah.E': 'charges: Slipstream recharge time (Data Dragon 0.5 s is between charges)',
  'Sylas.R': 'per-enemy steal lockout',
  'Teemo.R': 'charges: mushroom recharge time (Data Dragon 0.25 s is between throws)',
  'TahmKench.R': 'game data cooldown (Data Dragon has 0)',
  'Veigar.W': 'cooldown shrinks with stacks (the kit models it)',
  'Velkoz.W': 'charges: Void Rift recharge time',
  'Yasuo.E': 'per-target static cooldown',
};

const ref = (key: string) =>
  JSON.parse(readFileSync(join(__dirname, '../../../reference/kits', `${key}.json`), 'utf8')) as {
    abilities: Record<AbilitySlot, { ddragonCooldown?: number[] }>;
  };

describe.each(Object.keys(kits))('%s cooldowns', (key) => {
  for (const slot of ['Q', 'W', 'E', 'R'] as AbilitySlot[])
    it(`${slot} matches Data Dragon`, () => {
      if (EXCEPTIONS[`${key}.${slot}`]) return;
      const ab = kits[key].abilities[slot];
      const dd = ref(key).abilities[slot].ddragonCooldown ?? [];
      // Data Dragon lists 0 for charge-based abilities (Kalista E, Karthus Q): nothing to compare.
      if (dd.every((v) => v === 0)) return;
      const n = Math.min(ab.maxRank, dd.length);
      const ours = Array.from({ length: n }, (_, i) => +ab.cooldown(i + 1).toFixed(3));
      expect(ours).toEqual(dd.slice(0, n).map((v) => +v.toFixed(3)));
    });
});
