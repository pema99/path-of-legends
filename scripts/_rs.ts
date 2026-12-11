import { noRuneLocks, runeSearchTrees, searchRunes } from '../src/model/runeSearch';
const input = {"champion":"TahmKench","level":11,"ranks":{"Q":5,"W":3,"E":1,"R":2},"items":[3084,4633,2510,3083,3748,3009],"runes":{"primaryTree":8400,"keystone":8437,"primary":[8401,8444,8242],"secondaryTree":8300,"secondary":[],"shards":["attackSpeed","healthScaling","healthScaling"]},"enemy":{"champion":"TargetDummy","level":6,"bonusArmor":0,"bonusMr":0,"bonusHealth":0,"startHealthPct":100},"scenario":{"combo":["AA","Q","AA","R","W","AA"],"priority":["R","Q","W","AA"],"ehp":{"physicalPct":50,"magicPct":50,"truePct":0,"enemyLethality":0,"enemyArmorPenPct":0,"enemyMagicPenFlat":0,"enemyMagicPenPct":0}},"options":{"kit:TahmKench":{"regurgitate":"1","thickSkinEnhanced":false},"item:3084":{"stackHp":279},"rune:8437":{"stacks":7},"rune:8451":{"stacks":0}},"settings":{"dotTail":false,"itemActives":"off"}} as any;
const locks = { ...noRuneLocks(), secondaryTree: true };
const tree = Number(process.argv[2] ?? 0);
for (const t of runeSearchTrees(input.runes, locks)) {
  if (tree && t !== tree) continue;
  const t0 = performance.now();
  let last = 0;
  const r = searchRunes({ input, items: input.items, metric: 'comboEhp', perGold: false, mode: 'sim', locks, primaryTree: t, topK: 5 }, (d, tot) => { if (performance.now() - last > 2000) { last = performance.now(); console.log('  ', t, d, '/', tot); } });
  console.log(t, r.evaluated, r.results.length, r.error, ((performance.now() - t0) / 1000).toFixed(1) + 's');
}
