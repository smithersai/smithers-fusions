// After the fix fusion: an idle client can never bank more than one burst.
export function createLimiter(capacity: number, perSecond: number) {
  let tokens = capacity;
  let last = 0;
  return (nowSeconds: number): boolean => {
    tokens = Math.min(capacity, tokens + (nowSeconds - last) * perSecond);
    last = nowSeconds;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
