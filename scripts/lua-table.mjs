/**
 * Minimal parser for the Lua data modules on the League Wiki.
 * Supports: `return { ... }`, nested tables, ["key"] / [n] / bare keys,
 * strings ("", '', [[long]]), numbers, booleans, nil and comments.
 * Tables with only consecutive integer keys become arrays.
 */
export function parseLua(src) {
  let i = 0;
  const n = src.length;

  const fail = (msg) => {
    throw new Error(`${msg} at ${i}: ${JSON.stringify(src.slice(i, i + 40))}`);
  };

  function skip() {
    for (;;) {
      while (i < n && /\s/.test(src[i])) i++;
      if (src.startsWith('--', i)) {
        i += 2;
        const long = src.slice(i).match(/^\[(=*)\[/);
        if (long) {
          const close = `]${long[1]}]`;
          const end = src.indexOf(close, i);
          i = end < 0 ? n : end + close.length;
        } else {
          while (i < n && src[i] !== '\n') i++;
        }
        continue;
      }
      break;
    }
  }

  function str() {
    const q = src[i++];
    let out = '';
    while (i < n && src[i] !== q) {
      if (src[i] === '\\') {
        const c = src[++i];
        out += c === 'n' ? '\n' : c === 't' ? '\t' : c;
        i++;
      } else out += src[i++];
    }
    i++;
    return out;
  }

  function longStr() {
    const m = src.slice(i).match(/^\[(=*)\[/);
    const close = `]${m[1]}]`;
    i += m[0].length;
    const end = src.indexOf(close, i);
    const out = src.slice(i, end);
    i = end + close.length;
    return out.replace(/^\n/, '');
  }

  function value() {
    skip();
    const c = src[i];
    if (c === '{') return table();
    if (c === '"' || c === "'") return str();
    if (c === '[' && /^\[=*\[/.test(src.slice(i, i + 10))) return longStr();
    if (/[-\d.(]/.test(c)) return expr();
    const word = src.slice(i).match(/^[A-Za-z_]\w*/);
    if (word) {
      i += word[0].length;
      if (word[0] === 'true') return true;
      if (word[0] === 'false') return false;
      if (word[0] === 'nil') return null;
      fail(`unexpected identifier ${word[0]}`);
    }
    fail('unexpected token');
  }

  // Numeric expressions: the wiki occasionally writes values like `2+1000/17`.
  function expr() {
    let v = term();
    for (;;) {
      skip();
      if (src[i] === '+') { i++; v += term(); }
      else if (src[i] === '-' && src[i + 1] !== '-') { i++; v -= term(); }
      else return v;
    }
  }
  function term() {
    let v = factor();
    for (;;) {
      skip();
      if (src[i] === '*') { i++; v *= factor(); }
      else if (src[i] === '/') { i++; v /= factor(); }
      else return v;
    }
  }
  function factor() {
    skip();
    if (src[i] === '-') { i++; return -factor(); }
    if (src[i] === '(') {
      i++;
      const v = expr();
      skip();
      if (src[i] !== ')') fail('expected )');
      i++;
      return v;
    }
    const num = src.slice(i).match(/^(0x[0-9a-fA-F]+|\d*\.?\d+(?:[eE][-+]?\d+)?)/);
    if (!num) fail('expected number');
    i += num[0].length;
    return Number(num[0]);
  }

  function table() {
    i++; // {
    const obj = {};
    let auto = 1;
    let arrayLike = true;
    for (;;) {
      skip();
      if (src[i] === '}') {
        i++;
        break;
      }
      let key;
      if (src[i] === '[' && !/^\[=*\[/.test(src.slice(i, i + 10))) {
        i++;
        key = value();
        skip();
        if (src[i] !== ']') fail('expected ]');
        i++;
        skip();
        if (src[i] !== '=') fail('expected =');
        i++;
      } else {
        const m = src.slice(i).match(/^([A-Za-z_]\w*)\s*=(?!=)/);
        if (m) {
          key = m[1];
          i += m[0].length;
        } else {
          key = auto++;
        }
      }
      const v = value();
      if (typeof key !== 'number') arrayLike = false;
      obj[key] = v;
      skip();
      if (src[i] === ',' || src[i] === ';') i++;
    }
    const keys = Object.keys(obj);
    if (arrayLike && keys.length && keys.every((k, idx) => Number(k) === idx + 1)) {
      return keys.map((k) => obj[k]);
    }
    return obj;
  }

  skip();
  if (src.startsWith('return', i)) i += 6;
  return value();
}
