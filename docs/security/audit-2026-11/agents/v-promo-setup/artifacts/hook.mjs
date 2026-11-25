export async function resolve(spec, ctx, next) {
  if (spec === '@strukt/git')
    return { url: new URL('./fakegit.mjs', import.meta.url).href, shortCircuit: true };
  return next(spec, ctx);
}
