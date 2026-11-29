// Message statuses in the order they happen. Status callbacks can arrive
// more than once and out of order, so an update only moves a message forward.

// "pending" is ours: the row exists but the provider hasn't answered yet.
// The rest are Twilio's. Every final status shares one rank, so once a
// message is delivered, failed, or undelivered, a late callback can't change it.

const STATUS_RANK: Record<string, number> = {
  pending: 0,
  accepted: 1,
  scheduled: 1,
  queued: 2,
  sending: 3,
  sent: 4,
  delivered: 5,
  undelivered: 5,
  failed: 5,
  canceled: 5,
  read: 6,
};

export function isKnownStatus(status: string): boolean {
  return Object.hasOwn(STATUS_RANK, status);
}

export function shouldUpdateStatus(current: string, next: string): boolean {
  if (!isKnownStatus(next)) {
    return false;
  }
  if (!isKnownStatus(current)) {
    return true;
  }
  return STATUS_RANK[next] > STATUS_RANK[current];
}
