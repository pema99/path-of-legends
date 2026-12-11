/**
 * Metric expressions: `combo * pow(ehp, 2)`, `sqrt(dps) + hps`... Parsed by hand (no eval) into
 * a tree, compiled to a function of the metric variables, and analyzed for monotonicity:
 * dominance pruning in the optimizer is exact only when the metric never decreases as any
 * variable grows (all variables are ≥ 0 and grow with stats).
 *
 * Grammar: sum := product (('+' | '-') product)*; product := unary (('*' | '/') unary)*;
 * unary := '-' unary | power; power := atom ('^' unary)?; atom := number | name | name '(' args ')' | '(' sum ')'.
 */

type Node =
  | { k: 'num'; v: number }
  | { k: 'var'; name: string }
  | { k: 'neg'; a: Node }
  | { k: 'bin'; op: '+' | '-' | '*' | '/' | '^'; a: Node; b: Node }
  | { k: 'call'; fn: string; args: Node[] };

const FUNCTIONS: Record<string, { arity: [number, number]; fn: (...a: number[]) => number }> = {
  pow: { arity: [2, 2], fn: (a, b) => Math.pow(a, b) },
  sqrt: { arity: [1, 1], fn: (a) => Math.sqrt(Math.max(0, a)) },
  log: { arity: [1, 1], fn: (a) => Math.log(Math.max(1e-9, a)) },
  exp: { arity: [1, 1], fn: (a) => Math.exp(a) },
  abs: { arity: [1, 1], fn: (a) => Math.abs(a) },
  min: { arity: [1, 16], fn: (...a) => Math.min(...a) },
  max: { arity: [1, 16], fn: (...a) => Math.max(...a) },
};
export const EXPR_FUNCTIONS = Object.keys(FUNCTIONS);

export class ExprError extends Error {}

function tokenize(src: string) {
  const out: { t: 'num' | 'name' | 'op'; v: string; at: number }[] = [];
  const re = /\s*(?:(\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?|([A-Za-z_][A-Za-z0-9_]*)|(\*\*|[-+*/^(),×·]))/gy;
  let m: RegExpExecArray | null;
  let i = 0;
  while (i < src.length) {
    re.lastIndex = i;
    if (!src.slice(i).trim()) break;
    m = re.exec(src);
    if (!m) throw new ExprError(`Unexpected "${src.slice(i).trim()[0]}"`);
    const at = re.lastIndex - m[0].trimStart().length;
    if (m[2]) out.push({ t: 'name', v: m[2], at });
    else if (m[3]) out.push({ t: 'op', v: m[3] === '**' ? '^' : m[3] === '×' || m[3] === '·' ? '*' : m[3], at });
    else out.push({ t: 'num', v: m[0].trim(), at });
    i = re.lastIndex;
  }
  return out;
}

export function parse(src: string, variables: readonly string[]): Node {
  const tokens = tokenize(src);
  let p = 0;
  const peek = () => tokens[p];
  const take = (v?: string) => {
    const tok = tokens[p];
    if (!tok || (v !== undefined && tok.v !== v)) throw new ExprError(tok ? `Expected "${v}" before "${tok.v}"` : v ? `Missing "${v}"` : 'Incomplete expression');
    p++;
    return tok;
  };
  const sum = (): Node => {
    let a = product();
    while (peek()?.t === 'op' && (peek().v === '+' || peek().v === '-')) {
      const op = take().v as '+' | '-';
      a = { k: 'bin', op, a, b: product() };
    }
    return a;
  };
  const product = (): Node => {
    let a = unary();
    while (peek()?.t === 'op' && (peek().v === '*' || peek().v === '/')) {
      const op = take().v as '*' | '/';
      a = { k: 'bin', op, a, b: unary() };
    }
    return a;
  };
  const unary = (): Node => {
    if (peek()?.t === 'op' && peek().v === '-') {
      take();
      return { k: 'neg', a: unary() };
    }
    if (peek()?.t === 'op' && peek().v === '+') {
      take();
      return unary();
    }
    return power();
  };
  const power = (): Node => {
    const a = atom();
    if (peek()?.t === 'op' && peek().v === '^') {
      take();
      return { k: 'bin', op: '^', a, b: unary() };
    }
    return a;
  };
  const atom = (): Node => {
    const tok = peek();
    if (!tok) throw new ExprError('Incomplete expression');
    if (tok.t === 'num') {
      take();
      return { k: 'num', v: Number(tok.v) };
    }
    if (tok.t === 'name') {
      take();
      if (peek()?.v === '(') {
        const f = FUNCTIONS[tok.v];
        if (!f) throw new ExprError(`Unknown function ${tok.v}`);
        take('(');
        const args: Node[] = [];
        if (peek()?.v !== ')')
          for (;;) {
            args.push(sum());
            if (peek()?.v === ',') take(',');
            else break;
          }
        take(')');
        if (args.length < f.arity[0] || args.length > f.arity[1]) throw new ExprError(`${tok.v} takes ${f.arity[0] === f.arity[1] ? f.arity[0] : `${f.arity[0]}+`} argument${f.arity[1] > 1 ? 's' : ''}`);
        return { k: 'call', fn: tok.v, args };
      }
      if (!variables.includes(tok.v)) throw new ExprError(`Unknown variable ${tok.v}`);
      return { k: 'var', name: tok.v };
    }
    if (tok.v === '(') {
      take('(');
      const e = sum();
      take(')');
      return e;
    }
    throw new ExprError(`Unexpected "${tok.v}"`);
  };
  if (!tokens.length) throw new ExprError('Empty expression');
  const tree = sum();
  if (p < tokens.length) throw new ExprError(`Unexpected "${tokens[p].v}"`);
  return tree;
}

/**
 * Compile to a function of a context `C`: each variable node becomes `lookup(name)` itself, so a
 * bare variable compiles to its own getter and `a * b` to one multiplication (no per-call
 * allocation or name lookups).
 */
export function compile<C>(node: Node, lookup: (name: string) => (ctx: C) => number): (ctx: C) => number {
  switch (node.k) {
    case 'num': {
      const value = node.v;
      return () => value;
    }
    case 'var':
      return lookup(node.name);
    case 'neg': {
      const a = compile(node.a, lookup);
      return (v) => -a(v);
    }
    case 'bin': {
      const a = compile(node.a, lookup);
      const b = compile(node.b, lookup);
      switch (node.op) {
        case '+':
          return (v) => a(v) + b(v);
        case '-':
          return (v) => a(v) - b(v);
        case '*':
          return (v) => a(v) * b(v);
        case '/':
          return (v) => {
            const d = b(v);
            return d === 0 ? 0 : a(v) / d;
          };
        case '^':
          return (v) => Math.pow(a(v), b(v));
      }
    }
    // falls through (unreachable)
    case 'call': {
      const f = FUNCTIONS[node.fn].fn;
      const args = node.args.map((a) => compile(a, lookup));
      if (args.length === 1) {
        const [x] = args;
        return (v) => f(x(v));
      }
      if (args.length === 2) {
        const [x, y] = args;
        return (v) => f(x(v), y(v));
      }
      return (v) => f(...args.map((g) => g(v)));
    }
  }
}

/** Value of an expression without variables. */
const constantValue = (node: Node) => compile<unknown>(node, () => () => 0)(undefined);

export const variablesOf = (node: Node, out = new Set<string>()): Set<string> => {
  if (node.k === 'var') out.add(node.name);
  else if (node.k === 'neg') variablesOf(node.a, out);
  else if (node.k === 'bin') {
    variablesOf(node.a, out);
    variablesOf(node.b, out);
  } else if (node.k === 'call') node.args.forEach((a) => variablesOf(a, out));
  return out;
};

// ------------------------------------------------------------ monotonicity

type Dir = 'inc' | 'dec' | 'mixed';
/** How a subtree changes with each variable, and whether its value is known to be ≥ 0. */
interface Shape {
  dirs: Map<string, Dir>;
  nonNegative: boolean;
  /** Its value, when it has no variables. */
  constant?: number;
}

const flip = (d: Dir): Dir => (d === 'inc' ? 'dec' : d === 'dec' ? 'inc' : 'mixed');
const joinDirs = (a: Map<string, Dir>, b: Map<string, Dir>, flipB = false) => {
  const out = new Map(a);
  for (const [k, d0] of b) {
    const d = flipB ? flip(d0) : d0;
    const prev = out.get(k);
    out.set(k, prev === undefined || prev === d ? d : 'mixed');
  }
  return out;
};
const allMixed = (...shapes: Shape[]) => {
  const out = new Map<string, Dir>();
  for (const s of shapes) for (const k of s.dirs.keys()) out.set(k, 'mixed');
  return out;
};

function shape(node: Node): Shape {
  switch (node.k) {
    case 'num':
      return { dirs: new Map(), nonNegative: node.v >= 0, constant: node.v };
    case 'var':
      return { dirs: new Map([[node.name, 'inc']]), nonNegative: true };
    case 'neg': {
      const a = shape(node.a);
      return { dirs: new Map([...a.dirs].map(([k, d]) => [k, flip(d)])), nonNegative: a.constant !== undefined && a.constant <= 0, constant: a.constant !== undefined ? -a.constant : undefined };
    }
    case 'bin': {
      const a = shape(node.a);
      const b = shape(node.b);
      const constant = a.constant !== undefined && b.constant !== undefined ? constantValue(node) : undefined;
      switch (node.op) {
        case '+':
          return { dirs: joinDirs(a.dirs, b.dirs), nonNegative: a.nonNegative && b.nonNegative, constant };
        case '-':
          return { dirs: joinDirs(a.dirs, b.dirs, true), nonNegative: constant !== undefined && constant >= 0, constant };
        case '*': {
          // c × f: a negative constant flips f; two non-negative factors keep both directions.
          if (a.constant !== undefined) return { dirs: a.constant >= 0 ? b.dirs : new Map([...b.dirs].map(([k, d]) => [k, flip(d)])), nonNegative: a.constant >= 0 && b.nonNegative, constant };
          if (b.constant !== undefined) return { dirs: b.constant >= 0 ? a.dirs : new Map([...a.dirs].map(([k, d]) => [k, flip(d)])), nonNegative: b.constant >= 0 && a.nonNegative, constant };
          if (a.nonNegative && b.nonNegative) return { dirs: joinDirs(a.dirs, b.dirs), nonNegative: true };
          return { dirs: allMixed(a, b), nonNegative: false };
        }
        case '/': {
          if (b.constant !== undefined) return { dirs: b.constant > 0 ? a.dirs : new Map([...a.dirs].map(([k, d]) => [k, flip(d)])), nonNegative: b.constant > 0 && a.nonNegative, constant };
          if (a.nonNegative && b.nonNegative) return { dirs: joinDirs(a.dirs, b.dirs, true), nonNegative: true };
          return { dirs: allMixed(a, b), nonNegative: false };
        }
        case '^':
          return powShape(a, b, constant);
      }
    }
    // falls through (unreachable)
    case 'call': {
      const args = node.args.map(shape);
      const constant = args.every((s) => s.constant !== undefined) ? constantValue(node) : undefined;
      switch (node.fn) {
        case 'pow':
          return powShape(args[0], args[1], constant);
        case 'sqrt':
        case 'log':
        case 'exp':
          return { dirs: args[0].dirs, nonNegative: node.fn !== 'log', constant };
        case 'abs':
          return { dirs: args[0].nonNegative ? args[0].dirs : allMixed(args[0]), nonNegative: true, constant };
        default: // min, max: increasing in every argument
          return { dirs: args.reduce((m, s) => joinDirs(m, s.dirs), new Map<string, Dir>()), nonNegative: args.every((s) => s.nonNegative), constant };
      }
    }
  }
}

function powShape(base: Shape, exp: Shape, constant: number | undefined): Shape {
  if (exp.constant !== undefined && base.nonNegative) {
    const e = exp.constant;
    if (e === 0) return { dirs: new Map(), nonNegative: true, constant };
    return { dirs: e > 0 ? base.dirs : new Map([...base.dirs].map(([k, d]) => [k, flip(d)])), nonNegative: true, constant };
  }
  if (base.constant !== undefined && base.constant >= 1) return { dirs: exp.dirs, nonNegative: true, constant };
  return { dirs: allMixed(base, exp), nonNegative: base.nonNegative, constant };
}

/** True when the expression never decreases as any variable grows (pruning stays exact). */
export const isMonotone = (node: Node) => [...shape(node).dirs.values()].every((d) => d === 'inc');

/**
 * The exponents of an expression that is a plain product of powers (`a`, `a * b`,
 * `pow(a, 0.6) * b ^ 2`), or null for anything else. Used to show an expression in the
 * balance slider and the product builder.
 */
export function productOfPowers(src: string, variables: readonly string[]): Map<string, number> | null {
  let tree: Node;
  try {
    tree = parse(src, variables);
  } catch {
    return null;
  }
  const out = new Map<string, number>();
  const factor = (n: Node): boolean => {
    if (n.k === 'bin' && n.op === '*') return factor(n.a) && factor(n.b);
    const add = (name: string, e: number) => (out.set(name, (out.get(name) ?? 0) + e), true);
    if (n.k === 'var') return add(n.name, 1);
    if (n.k === 'bin' && n.op === '^' && n.a.k === 'var' && n.b.k === 'num') return add(n.a.name, n.b.v);
    if (n.k === 'call' && n.fn === 'pow' && n.args[0].k === 'var' && n.args[1].k === 'num') return add(n.args[0].name, n.args[1].v);
    return false;
  };
  return factor(tree) ? out : null;
}

/** `{a: 1, b: 2}` → `a * pow(b, 2)` (zero exponents dropped). */
export function productExpression(exponents: [string, number][]): string {
  const parts = exponents.filter(([, e]) => e !== 0).map(([v, e]) => (e === 1 ? v : `pow(${v}, ${+e.toFixed(3)})`));
  return parts.join(' * ');
}
