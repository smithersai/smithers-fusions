// First draft: refills by elapsed time, but never caps the balance.
export function createLimiter(capacity: number, perSecond: number) {
  let tokens = capacity;
  let last = 0;
  return (nowSeconds: number): boolean => {
    tokens = tokens + (nowSeconds - last) * perSecond;
    last = nowSeconds;
    if (tokens < 1) return false;
    tokens -= 1;
    return true;
  };
}
