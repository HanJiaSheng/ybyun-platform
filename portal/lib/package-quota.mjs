function nonNegativeNumber(value) {
  const number = Number(value);
  return Number.isFinite(number) ? Math.max(0, number) : 0;
}

// The portal package ledger is intentionally separate from New API's lifetime
// used_quota counter.  A package always reconciles as total = used + remaining.
export function buildPackageQuotaSummary(user = {}, usage = []) {
  const remaining = nonNegativeNumber(user.balance);
  const issued = nonNegativeNumber(user.packageCredits);
  const total = Math.max(issued, remaining);
  const used = Math.max(0, total - remaining);
  const detailed = (Array.isArray(usage) ? usage : [])
    .reduce((sum, item) => sum + nonNegativeNumber(item?.cost), 0);

  return {
    total,
    used,
    remaining,
    detailed,
    unitemized: Math.max(0, used - detailed),
  };
}
