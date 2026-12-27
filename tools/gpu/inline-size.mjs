// Rough measure of how big a shader gets once the compiler copies each helper
// into every place it is called (which GPU compilers do). Counts statements.
import fs from 'fs';
export function inlinedSize(src, entry) {
  const fns = {};
  const re = /fn\s+(\w+)\s*\([^)]*\)[^{]*\{/g; let m;
  while ((m = re.exec(src))) {
    let i = re.lastIndex, depth = 1;
    while (depth) { if (src[i] === '{') depth++; else if (src[i] === '}') depth--; i++; }
    fns[m[1]] = src.slice(re.lastIndex, i - 1);
  }
  const memo = {};
  const size = name => {
    if (memo[name] != null) return memo[name];
    const body = fns[name];
    let n = (body.match(/;/g) || []).length;
    for (const callee of Object.keys(fns)) {
      if (callee === name) continue;
      const calls = (body.match(new RegExp('\\b' + callee + '\\s*\\(', 'g')) || []).length;
      if (calls) n += calls * size(callee);
    }
    return (memo[name] = n);
  };
  return size(entry);
}
if (import.meta.url === `file://${process.argv[1]}`) {
  for (const f of process.argv.slice(2)) {
    const s = fs.readFileSync(f, 'utf8');
    console.log(f.padEnd(18), 'sweep:', inlinedSize(s, 'sweep').toLocaleString('en-US').padStart(9), ' statements once everything is copied in    field test alone:', inlinedSize(s, 'fieldtest').toLocaleString('en-US'));
  }
}
