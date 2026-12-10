import { describe, expect, it } from 'vitest';
import { attacksPerSecond, bonus } from '../../engine/types';
import { defaultInput } from '../../model/defaults';
import { evaluate } from '../../model/evaluate';
import { autoRanks } from '../../model/ranks';
import type { CalcInput } from '../../model/types';
import { kits } from './index';

const ID = 'kit:LeeSin';

function input(options: Record<string, number | boolean | string> = {}): CalcInput {
  const i = defaultInput();
  const kit = kits.LeeSin;
  return {
    ...i,
    champion: 'LeeSin',
    level: 18,
    ranks: autoRanks(18, kit.defaultMaxOrder, kit),
    items: [],
    runes: { ...i.runes, keystone: 0, primary: [], secondary: [] },
    options: { [ID]: options },
  };
}
const combo = (i: CalcInput, actions: string[]) => {
  i.scenario.combo = actions as never;
  return evaluate(i, { combo: true });
};
const row = (ev: ReturnType<typeof combo>, source: string) => ev.combo!.breakdown.find((b) => b.source === source);

describe('LeeSin kit', () => {
  it('Q rank 5: Sonic Wave 180 + 90% bonus AD; Resonating Strike +1% per 1% missing health', () => {
    const i = input({ recasts: 'immediate' });
    i.enemy.startHealthPct = 50;
    const ev = combo(i, ['Q']);
    const q1 = row(ev, 'Q · Sonic Wave')!;
    expect(q1.raw).toBeCloseTo(180 + 0.9 * bonus(ev.sheet, 'ad'), 6);
    const missing = 0.5 + q1.total / ev.target.maxHealth;
    expect(row(ev, 'Q · Resonating Strike')!.raw).toBeCloseTo(q1.raw * (1 + missing), 6);
  });

  it('Dragon’s Rage rank 3: 550 + 200% bonus AD, collision adds 18% bonus health', () => {
    const plain = combo(input(), ['R']);
    expect(row(plain, 'R · Dragon’s Rage')!.raw).toBeCloseTo(550 + 2 * bonus(plain.sheet, 'ad'), 6);
    const i = input({ rCollision: true });
    i.enemy.bonusHealth = 1000;
    const kicked = combo(i, ['R']);
    expect(row(kicked, 'R · Dragon’s Rage (collision)')!.raw).toBeCloseTo(550 + 2 * bonus(kicked.sheet, 'ad') + 180, 6);
  });

  it('Flurry: 2 faster attacks after each cast; weaving the recast grants 2 more', () => {
    const attackTimes = (recasts: string) =>
      combo(input({ recasts }), ['W', 'AA', 'AA', 'AA', 'AA', 'AA', 'AA'])
        .combo!.timeline.filter((e) => e.action === 'AA')
        .map((e) => e.t);
    const sheet = evaluate(input(), {}).sheet;
    const normal = 1 / attacksPerSecond(sheet);
    const flurry = 1 / attacksPerSecond({ ...sheet, total: { ...sheet.total, attackSpeed: sheet.total.attackSpeed + 40 } });
    const gaps = (t: number[]) => t.slice(1).map((x, k) => x - t[k]);

    const immediate = gaps(attackTimes('immediate'));
    expect(immediate[0]).toBeCloseTo(flurry, 6);
    expect(immediate[1]).toBeCloseTo(flurry, 6);
    expect(immediate[2]).toBeCloseTo(normal, 6);

    const weave = gaps(attackTimes('weave'));
    for (let k = 0; k < 4; k++) expect(weave[k]).toBeCloseTo(flurry, 6);
    expect(weave[4]).toBeCloseTo(normal, 6);
  });
});
