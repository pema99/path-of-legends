#!/usr/bin/env node
/**
 * Reference data for writing champion kits: for every champion, each ability's spells with
 * cooldowns, costs, cast timings, per-rank data values and the game's own damage formulas
 * (CommunityDragon `<champ>.bin.json`), rendered as readable expressions, plus the Data
 * Dragon names, max ranks and descriptions.
 *
 * Output: reference/kits/<Key>.json (not bundled into the app). Kit modules in
 * src/content/champions/ are written by hand from this plus the League Wiki; see
 * docs/KITS.md.
 *
 * Usage: npm run sync-kits [-- Key1 Key2 ...]
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const outDir = join(root, 'reference', 'kits');
mkdirSync(outDir, { recursive: true });

const DD = 'https://ddragon.leagueoflegends.com';
const CD = 'https://raw.communitydragon.org/latest/game/data/characters';

async function get(url) {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url, { headers: { 'User-Agent': 'path-of-legends-data-sync/0.1' } });
    if (res.ok) return res.json();
    if (attempt >= 2 || res.status === 404) throw new Error(`${res.status} fetching ${url}`);
    await new Promise((r) => setTimeout(r, 1000 * (attempt + 1)));
  }
}

// ------------------------------------------------------------ formula rendering
// CDragon stat enum (inferred from ratio names across champions; unknown ids print as stat#N).
const STATS = { 0: 'AP', 1: 'armor', 2: 'AD', 4: 'attack speed', 6: 'MR', 7: 'move speed', 9: 'crit damage', 12: 'max health', 14: 'current health' };
const FORMULA = { 0: '', 1: 'base ', 2: 'bonus ' };
const stat = (p) => `${FORMULA[p.mStatFormula ?? 0] ?? `formula#${p.mStatFormula} `}${STATS[p.mStat ?? 0] ?? `stat#${p.mStat}`}`;
const num = (x) => (typeof x === 'number' ? +x.toPrecision(6) : x);

function part(p) {
  if (!p || typeof p !== 'object') return String(p);
  switch (p.__type) {
    case 'NamedDataValueCalculationPart':
      return p.mDataValue;
    case 'NumberCalculationPart':
      return String(num(p.mNumber));
    case 'StatByNamedDataValueCalculationPart':
      return `${p.mDataValue} × ${stat(p)}`;
    case 'StatByCoefficientCalculationPart':
      return `${num(p.mCoefficient ?? 0)} × ${stat(p)}`;
    case 'StatBySubPartCalculationPart':
      return `(${part(p.mSubpart)}) × ${stat(p)}`;
    case 'ProductOfSubPartsCalculationPart':
      return `(${part(p.mPart1)}) × (${part(p.mPart2)})`;
    case 'SumOfSubPartsCalculationPart':
      return `(${(p.mSubparts ?? []).map(part).join(' + ')})`;
    case 'ClampSubPartsCalculationPart':
      return `clamp(${(p.mSubparts ?? []).map(part).join(' + ')}, ${num(p.mFloor)}, ${num(p.mCeiling)})`;
    case 'ByCharLevelInterpolationCalculationPart':
      // mScaleByStatProgressionMultiplier: the champion stat-growth curve, not a straight line.
      return `${p.mScaleByStatProgressionMultiplier ? 'byLevelGrowth' : 'byLevel'}(${num(p.mStartValue ?? 0)} → ${num(p.mEndValue ?? 0)})`;
    case 'ByCharLevelBreakpointsCalculationPart': {
      const bps = (p.mBreakpoints ?? []).map(
        (b) =>
          `L${b.mLevel}:` +
          [b.mAdditionalBonusAtThisLevel != null && `+${num(b.mAdditionalBonusAtThisLevel)}`, b.mBonusPerLevelAtAndAfter != null && `+${num(b.mBonusPerLevelAtAndAfter)}/lvl`]
            .filter(Boolean)
            .join(' '),
      );
      return `levelBreakpoints(L1 ${num(p.mLevel1Value ?? 0)}, +${num(p.mInitialBonusPerLevel ?? 0)}/lvl${bps.length ? '; ' + bps.join(', ') : ''})`;
    }
    case 'BuffCounterByNamedDataValueCalculationPart':
      return `${p.mDataValue} × stacks(${p.mBuffName})`;
    case 'BuffCounterByCoefficientCalculationPart':
      return `${num(p.mCoefficient)} × stacks(${p.mBuffName})`;
    case 'EffectValueCalculationPart':
      return `effect${(p.mEffectIndex ?? 0) + 1}`;
    case 'AbilityResourceByCoefficientCalculationPart':
      return `${num(p.mCoefficient)} × ${p.mAbilityResource ? 'secondary' : ''}resource`;
    case 'CooldownMultiplierCalculationPart':
      return 'cooldownMultiplier';
    default:
      return JSON.stringify(p, (k, v) => (typeof v === 'number' ? num(v) : v));
  }
}

function calc(c) {
  if (!c || typeof c !== 'object') return String(c);
  if (c.__type === 'GameCalculationModified')
    return `(${c.mModifiedGameCalculation}) × ${c.mMultiplier ? part(c.mMultiplier) : '?'}`;
  if (c.__type === 'GameCalculationConditional')
    return `if ${JSON.stringify(c.mConditionalCalculationRequirements)} then ${c.mConditionalGameCalculation} else ${c.mDefaultGameCalculation}`;
  let s = (c.mFormulaParts ?? []).map(part).join(' + ') || '0';
  if (c.mMultiplier) s = `(${s}) × ${part(c.mMultiplier)}`;
  if (c.mDisplayAsPercent) s += '  [shown as %]';
  return s;
}

// --------------------------------------------------------------- spell digest
/** Ranks 1..maxRank of a per-rank array (index 0 is rank 0). Collapses constant arrays. */
const ranks = (arr, maxRank) => {
  if (!Array.isArray(arr)) return undefined;
  const r = arr.slice(1, maxRank + 1).map(num);
  return r.every((x) => x === r[0]) ? r[0] : r;
};

const SPELL_FIELDS = {
  castTime: 'castTime',
  mCastTime: 'castTime',
  delayCastOffsetPercent: 'delayCastOffsetPercent',
  delayTotalTimePercent: 'delayTotalTimePercent',
  mChannelDuration: 'channelDuration',
  mCastRange: 'castRange',
  castRange: 'castRange',
  missileSpeed: 'missileSpeed',
  mMissileSpeed: 'missileSpeed',
  mCastRadius: 'castRadius',
  castRadius: 'castRadius',
  mMaxAmmo: 'maxAmmo',
  mAmmoRechargeTime: 'ammoRechargeTime',
  mAmmoCountHiddenInUi: 'ammoHidden',
  mCanMoveWhileChanneling: 'canMoveWhileChanneling',
  mApplyAttackDamage: 'applyAttackDamage',
  mApplyAttackEffect: 'applyAttackEffect',
  mCantCancelWhileWindingUp: 'cantCancelWhileWindingUp',
  useAnimatorFramerate: 'useAnimatorFramerate',
};

function digestSpell(path, s, maxRank) {
  const out = { name: path.split('/').pop() };
  // Icon file stems (for kitIcon/cdragonIcon in kits), e.g. JayceQ_Ranged.
  const icons = [...new Set((s.mImgIconName ?? []).map((p) => p.split('/').pop().replace(/\.(dds|tex|png)$/i, '')))];
  if (icons.length) out.icon = icons.length === 1 ? icons[0] : icons;
  const cd = ranks(s.cooldownTime, maxRank);
  if (cd !== undefined) out.cooldown = cd;
  const cost = ranks(s.mana, maxRank);
  if (cost !== undefined && cost !== 0) out.cost = cost;
  for (const [k, as] of Object.entries(SPELL_FIELDS)) {
    if (s[k] == null) continue;
    const v = Array.isArray(s[k]) ? ranks(s[k], maxRank) : num(s[k]);
    if (v !== undefined && v !== 0 && v !== false) out[as] = v;
  }
  const values = {};
  for (const d of s.DataValues ?? s.mDataValues ?? []) {
    const name = d.mName ?? d.name;
    const v = ranks(d.mValues ?? d.values, maxRank);
    if (name && v !== undefined) values[name] = v;
  }
  if (Object.keys(values).length) out.values = values;
  const effects = (s.mEffectAmount ?? [])
    .map((e, i) => [`effect${i + 1}`, ranks(e.value, maxRank)])
    .filter(([, v]) => v !== undefined && !(v === 0) && !(Array.isArray(v) && v.every((x) => x === 0)));
  if (effects.length) out.effects = Object.fromEntries(effects);
  const calcs = {};
  for (const [name, c] of Object.entries(s.mSpellCalculations ?? {})) calcs[name] = calc(c);
  if (Object.keys(calcs).length) out.formulas = calcs;
  return out;
}

const plain = (html) =>
  (html ?? '')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .trim();

// --------------------------------------------------------------- champions
const version = (await get(`${DD}/api/versions.json`))[0];
const all = Object.values((await get(`${DD}/cdn/${version}/data/en_US/champion.json`)).data).map((c) => c.id);
const keys = process.argv.slice(2).length ? process.argv.slice(2) : all;

async function sync(key) {
  const dd = (await get(`${DD}/cdn/${version}/data/en_US/champion/${key}.json`)).data[key];
  const lower = key.toLowerCase();
  const bin = await get(`${CD}/${lower}/${lower}.bin.json`);
  const abilities = Object.entries(bin).filter(([, v]) => v?.__type === 'AbilityObject');
  const spellsByPath = Object.fromEntries(Object.entries(bin).filter(([, v]) => v?.mSpell).map(([k, v]) => [k, v.mSpell]));
  const record = Object.entries(bin).find(([k]) => k.endsWith('/CharacterRecords/Root'))?.[1];
  const slotNames = (record?.spellNames ?? []).map((n) => n.split('/')[0]);

  const out = { key, name: dd.name, ddragonVersion: version, abilities: {} };
  // Match each slot's AbilityObject: by the character record's slot spell name, else by suffix.
  const bySlot = {};
  for (const [i, slot] of ['Q', 'W', 'E', 'R'].entries())
    bySlot[slot] =
      abilities.find(([k]) => k.endsWith('/' + slotNames[i])) ?? abilities.find(([k]) => new RegExp(`${slot}Ability$`).test(k));
  const contains = ([, ab], spellName) =>
    [ab.mRootSpell, ...(ab.mChildSpells ?? [])].some((p) => p?.split('/').pop() === spellName);
  const taken = new Set(Object.values(bySlot).filter(Boolean).map(([k]) => k));
  const leftovers = abilities.filter(([k]) => !taken.has(k));
  bySlot.P =
    abilities.find(([k]) => /Passive(Ability)?$/i.test(k)) ??
    (record?.passiveSpell && abilities.find((ab) => contains(ab, record.passiveSpell))) ??
    (leftovers.length === 1 ? leftovers[0] : undefined);
  const passiveSpellPath =
    !bySlot.P && record?.passiveSpell && Object.keys(spellsByPath).find((p) => p.split('/').pop() === record.passiveSpell);

  const slots = ['P', 'Q', 'W', 'E', 'R'];
  for (const slot of slots) {
    const ddSpell = slot === 'P' ? dd.passive : dd.spells['QWER'.indexOf(slot)];
    const maxRank = slot === 'P' ? 1 : ddSpell.maxrank;
    const ab = bySlot[slot];
    const childPaths = ab ? [ab[1].mRootSpell, ...(ab[1].mChildSpells ?? [])] : passiveSpellPath && slot === 'P' ? [passiveSpellPath] : [];
    const spells = [...new Set(childPaths)].filter((p) => spellsByPath[p]).map((p) => digestSpell(p, spellsByPath[p], slot === 'P' ? 6 : maxRank));
    out.abilities[slot] = {
      name: ddSpell.name,
      maxRank,
      description: plain(ddSpell.description),
      ...(slot !== 'P' && { ddragonCooldown: ddSpell.cooldown, ddragonCost: ddSpell.cost, range: ddSpell.range }),
      spells,
    };
  }
  // Spells not reachable from the five ability objects (forms, empowered variants, missiles).
  const used = new Set(Object.values(out.abilities).flatMap((a) => a.spells.map((s) => s.name)));
  out.otherSpells = Object.entries(spellsByPath)
    .filter(([p, s]) => !used.has(p.split('/').pop()) && (s.mSpellCalculations || s.DataValues || s.mDataValues))
    .map(([p, s]) => digestSpell(p, s, 6));
  writeFileSync(join(outDir, `${key}.json`), JSON.stringify(out, null, 1) + '\n');
  return out;
}

let done = 0;
const failed = [];
const queue = [...keys];
await Promise.all(
  Array.from({ length: 6 }, async () => {
    for (let key; (key = queue.shift()); ) {
      try {
        await sync(key);
        done++;
      } catch (e) {
        failed.push(`${key}: ${e.message}`);
      }
    }
  }),
);
console.log(`wrote ${done} kits to reference/kits/`);
if (failed.length) console.log('failed:\n  ' + failed.join('\n  '));
