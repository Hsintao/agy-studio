export async function waitFor(predicate, { timeout = 3000, interval = 15, label = 'condition' } = {}) {
  const deadline = Date.now() + timeout;
  let lastErr = null;
  while (true) {
    try {
      const val = await predicate();
      if (val) return val;
    } catch (err) {
      lastErr = err;
    }
    if (Date.now() >= deadline) {
      if (lastErr) throw lastErr;
      throw new Error(`waitFor timed out after ${timeout}ms waiting for ${label}`);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}
