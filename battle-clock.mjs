// Game logic advances in fixed 50 ms steps, independently of rendering.
// Keep one-second native controls separate from per-tick projections.
export const battleHz=20;
// Spread both halves across starting phases of four- and five-second
// signatures. A coprime stride also spreads the short 64-trial screen.
export function soloStartMs(index) {
  const cycle=battleHz*20;
  return (index%cycle*153%cycle)*(1000/battleHz);
}
export function checkBattleClock(runtime) {
  const rules=[...runtime.matchAll(/\bconst\s+LOGIC_TICK_MS\s*=\s*(?:1e3|1000)\s*\/\s*(\d+)\s*[;,]/g)];
  if (rules.length!==1 || Number(rules[0][1])!==battleHz ||
      !/\bcreateFixedStepRunner\(\s*\{\s*stepMs\s*:\s*LOGIC_TICK_MS\s*,/.test(runtime))
    throw new Error('Unsupported game combat step');
}
