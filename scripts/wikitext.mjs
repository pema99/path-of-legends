/**
 * Best-effort conversion of League Wiki template markup to readable plain text.
 * Used for item/rune tooltips only; numbers that drive calculations are
 * transcribed into content modules by hand (with the wiki text as reference).
 */

const DISPLAY_ARG = {
  ai: 2, ais: 2, cai: 2,
  ii: 1, iis: 1, ri: 1, nie: 1, ci: 1, cis: 1,
  tip: 1, sti: 1,
};

function renderTemplate(inner) {
  const parts = inner.split('|');
  const name = parts[0].trim().toLowerCase();
  const pos = parts.slice(1).filter((p) => !/^\s*[\w-]+\s*=/.test(p));
  const named = Object.fromEntries(
    parts.slice(1).filter((p) => /^\s*[\w-]+\s*=/.test(p)).map((p) => {
      const k = p.indexOf('=');
      return [p.slice(0, k).trim(), p.slice(k + 1).trim()];
    }),
  );
  const first = (pos[0] ?? '').trim();

  if (name in DISPLAY_ARG) return (pos[DISPLAY_ARG[name]] ?? first).trim();
  switch (name) {
    case 'rd':
      return pos.length > 1 ? `${first} (melee) / ${pos[1].trim()} (ranged)` : first;
    case 'adaptive':
      return `${first} adaptive force`;
    case 'st':
      return `${first}: ${(pos[1] ?? '').trim()}`;
    case 'dv':
      return pos.map((p) => p.trim()).join(' / ');
    case 'pp':
    case 'passive progression': {
      const key = named.key ?? '';
      const m = first.match(/^\s*([-\d./*()]+)\s+to\s+([-\d./*()]+)/);
      if (m) {
        const fmt = (x) => {
          try {
            // eslint-disable-next-line no-new-func
            const v = Function(`return (${x})`)();
            return `${Math.round(v * 100) / 100}${key}`;
          } catch {
            return x + key;
          }
        };
        return `${fmt(m[1])} – ${fmt(m[2])} (based on ${named.type ?? 'level'})`;
      }
      return first + key;
    }
    default:
      return first;
  }
}

export function wikiToText(src) {
  let s = String(src);
  // Links: [[File:...]] removed, [[a|b]] -> b, [[a]] -> a
  const links = () => {
    s = s.replace(/\[\[(?:File|Image):[^\]]*\]\]/gi, '');
    s = s.replace(/\[\[([^\]|]*)\|([^\]]*)\]\]/g, '$2');
    s = s.replace(/\[\[([^\]]*)\]\]/g, '$1');
  };
  links();
  // Resolve innermost templates repeatedly.
  for (let guard = 0; guard < 500 && s.includes('{{'); guard++) {
    const next = s.replace(/\{\{((?:(?!\{\{|\}\}).)*)\}\}/gs, (_, inner) => renderTemplate(inner));
    if (next === s) break;
    s = next;
    links();
  }
  return s
    .replace(/'''|''/g, '')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/ +([.,)])/g, '$1')
    .trim();
}
