# Adobe AIR 32 JavaScript Compatibility

Steward runs as a userscript inside the TSO client, which is built on **Adobe AIR 32.0.0.116**. The JavaScript engine in that AIR version is roughly ES5 with a few ES6 additions. **Modern syntax that is standard everywhere else (arrow functions, `let`, template literals, `Promise`) does not work and will crash the entire game client.**

This document is the canonical compatibility reference. The ESLint configuration in `.eslintrc.json` enforces most of these rules, and each violation that it finds fails CI. It has no rule for some of them, for example `const`, generators, `console.*` and `Object.assign`.

## TL;DR

- Use `var`. No `let` and no `const`.
- Use traditional `function () { ... }` expressions. No arrow functions.
- Use string concatenation (`'a' + b`). No template literals.
- Use `.indexOf(x) > -1`. No `.includes()`, no `.startsWith()`, no `.endsWith()`.
- Use `for (var i = 0; ...)` or `$.each(arr, fn)`. No `for...of`. `.forEach()` works on real arrays but is unreliable on game-provided vectors.
- Use callbacks/responders. No `Promise`/`async`/`await`.
- Use plain objects as key maps. No `Set`/`Map`.
- Use `Steward.kernel.log(...)`. There is no `console` object unless you go through `air.Introspector.Console`.

## Supported

### Variable declarations
- `var` — fully supported.
- `const` — the engine supports it at the top level of a file or function. Do not use it in `src/`: the rule for authors is `var` only.

### Functions
- `function name() {}` declarations.
- `function () {}` expressions.
- Closures, callbacks.
- `arguments` object.
- `Function.prototype.apply`, `Function.prototype.call`, `Function.prototype.bind`.

### Strings
- `.indexOf()`, `.lastIndexOf()`
- `.substring()`, `.substr()`, `.slice()`
- `.split()`, `.toLowerCase()`, `.toUpperCase()`
- `.replace()` (string and RegExp)
- `.charAt()`, `.charCodeAt()`
- `.trim()` (ES5)
- String concatenation with `+`.

### Arrays
- `[]` literals, `new Array(...)`.
- `.length`, `[i]` index access.
- `.push()`, `.pop()`, `.shift()`, `.unshift()`.
- `.splice()`, `.slice()`.
- `.concat()`, `.join()`.
- `.sort()`, `.reverse()`.
- `.indexOf()`, `.lastIndexOf()`.
- `.forEach()`, `.map()`, `.filter()`, `.reduce()` — work on real arrays. **Game-provided vectors do not always behave like arrays. When you iterate game data, prefer `$.each` or numeric `for` loops.**

### Objects
- `{ key: value }` literals.
- `obj.prop` and `obj['prop']` access.
- `new`, `instanceof`, `typeof`.
- `Object.keys(obj)`.
- `Object.prototype.hasOwnProperty`.

### Control flow
- `if/else`, `switch/case`.
- `for`, `while`, `do/while`.
- `try/catch/finally`.
- `break`, `continue`, `return`.

### Other
- Regular expressions, including all ES5 flags.
- `JSON.parse()`, `JSON.stringify()`.
- Ternary operator `? :`.
- `Date.parse()` and `new Date(string)` do not read ISO 8601 strings such as GitHub's `2026-01-02T03:04:05Z`: they return `NaN`. Parse such a string yourself with a regex and `Date.UTC` (see `isoMs` in `src/modules/updater/releases.js`).
- jQuery (`$`) is loaded by the host client.
- `air.*` (file system, events, native windows) — see `docs/TSO_API.md`.
- `game`, `swmmo`, `loca`, `assets` globals — see `docs/TSO_API.md`.
- The host client provides UI helpers: `createModalWindow`, `createTableRow`, `createSwitch`, `getImageTag`, `Modal`, `MenuItem`.

## Not supported

If you use one of the following, it will either fail to parse or throw at runtime. In many cases, it also crashes the entire game client.

### Variable declarations
- `let` — **parse error**.
- Block-scoped declarations.

### Modern syntax
- Arrow functions `() => {}` — `not a function` at runtime.
- Template literals `` `hello ${name}` ``.
- Destructuring `var { x } = obj` and `var [a, b] = arr`.
- Spread `...arr` and rest `function f(...args)`.
- `class` declarations and expressions.
- `for...of`.

### String / array methods
- `String.prototype.includes`, `.startsWith`, `.endsWith`, `.padStart`, `.padEnd`, `.repeat`.
- `Array.prototype.includes`, `.find`, `.findIndex`, `.flat`, `.flatMap`.
- `Array.from`, `Array.of`.

### Async
- `Promise`.
- `async`/`await`.
- Generators (`function*`, `yield`).

### Collection types
- `Set`, `Map`, `WeakSet`, `WeakMap`.
- `Symbol`.

### Modules
- `import`, `export`.

### Other
- `console.*` — there is no global `console`. Use `Steward.kernel.log(...)` (which falls back to `air.Introspector.Console` and the in-game console when present).
- `Object.assign` — unreliable. Use explicit copies.
- `Object.values`, `Object.entries` — not supported. Iterate `Object.keys` and look up.
- Computed property names `{ [key]: value }`.
- ES3 reserved words (e.g. `typeof`, `default`, `delete`, `class`, `new`) as unquoted object keys or dot-properties. If you use one, the whole file fails to parse silently (the script never runs and no error is logged). A quoted key in an object literal (`{ 'default': 1 }`) is safe, because the build keeps object keys quoted. A bracket read with a literal reserved word (`x['default']`) is not safe, because the build's minifier rewrites it to `x.default`. So never read or write a property by name with a reserved word. Pick another name (`isDefault`, `shortBefore`). `tests/kernel/air-reserved.test.js` fails on a literal reserved subscript in `src/`.

## Steward source patterns

Every Steward source file is a self-attaching IIFE on the global `Steward` namespace:

```js
(function (S) {
    S.core.zone = {
        isHome: function () {
            try {
                return game.gi.isOnHomzone();
            } catch (e) {
                Steward.kernel.log('zone', 'isHome failed: ' + e);
                return false;
            }
        }
    };
})(Steward);
```

- `var` for every variable, also for enum tables. No `let` and no `const`.
- Concatenate strings with `+`.
- Iterate game vectors with `$.each` or `for (var i = 0; i < vec.length; i++)`.
- Wrap any call into game APIs in `try/catch`. Failures must never propagate up to the kernel tick.
- Never reference modern globals (`Map`, `Set`, `Promise`, `Reflect`, `Proxy`).

## Substitution cheat sheet

| Modern (don't use)                 | AIR-compatible (use this)                                          |
|------------------------------------|--------------------------------------------------------------------|
| `let x = 1;`                       | `var x = 1;`                                                       |
| `const f = x => x + 1;`            | `var f = function (x) { return x + 1; };`                          |
| `` `hello ${name}` ``              | `'hello ' + name`                                                  |
| `arr.includes(x)`                  | `arr.indexOf(x) > -1`                                              |
| `s.startsWith('foo')`              | `s.indexOf('foo') === 0`                                           |
| `arr.find(fn)`                     | `arr.filter(fn)[0]` (or a `for` loop)                              |
| `for (const item of arr) {}`       | `for (var i = 0; i < arr.length; i++) { var item = arr[i]; }`      |
| `const { a, b } = obj;`            | `var a = obj.a, b = obj.b;`                                        |
| `[...arr1, ...arr2]`               | `arr1.concat(arr2)`                                                |
| `new Set(arr)`                     | `var seen = {}; for (...) { seen[arr[i]] = true; }`                |
| `new Promise(...)`                 | Pass a callback / responder.                                       |
| `console.log(x)`                   | `Steward.kernel.log('category', x)`                                |

## Detecting violations

```bash
npm run lint     # AIR ruleset over src/
```

`npm run lint` runs ESLint's JS entry through the current node, so it works on Windows. The ruleset also bans ES3 reserved words as unquoted keys and dot-properties (see "Other" under Not supported).

The pre-commit hook runs the same lint over the staged `src/` files. If lint fails, the CI run fails. On a PR you can still test the bundle, because CI uploads it before lint runs. The Release workflow runs lint first and makes no release if lint fails.

### Why ESLint and not Biome

ESLint is the **authoritative** source-of-truth for AIR-compatibility checks because its `no-restricted-syntax` rule lets us ban specific AST node types (`ArrowFunctionExpression`, `TemplateLiteral`, `RestElement`, `Set`/`Map`/`Promise` constructors, etc.). The full list is in `.eslintrc.json`.

Biome's defaults *recommend the opposite*. The rules `useArrowFunction`, `useTemplate`, `useConst`, `noVar`, `noArguments` would all rewrite AIR-compatible code into AIR-crashing code. The repository ships a `biome.jsonc` that disables every Biome rule that conflicts with the AIR-32 ruleset. Because of this, the VS Code Biome extension stops emitting contradictory warnings. **Do not enable those rules**. Each one points the wrong way for this runtime.

Biome's formatter is also disabled for source files. The IIFE / kernel-prefix conventions are formatted by hand to match `docs/ARCHITECTURE.md`.

## Why does any of this matter?

The Adobe AIR 32 runtime is from 2019 and is no longer updated. It does not get the JavaScript engine improvements that modern browsers received. There is a worse problem: unsupported syntax does not cause a thrown `SyntaxError`. Instead, the engine often fails to parse a whole file, and this also breaks the surrounding userscript ecosystem. **One stray `let` can crash the client on launch.** Use the patterns above, and let ESLint catch what you miss.
