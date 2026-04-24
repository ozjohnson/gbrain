export function nextCheckAt(kickedOffAt: Date, now: Date): Date {
  const ageMs = now.getTime() - kickedOffAt.getTime();
  const ageMin = ageMs / (1000 * 60);

  let delayMin = 5;
  if (ageMin < 15) {
    delayMin = 5;
  } else if (ageMin < 60) {
    delayMin = 10;
  } else if (ageMin < 240) { // 4h
    delayMin = 20;
  } else if (ageMin < 1440) { // 24h
    delayMin = 60;
  } else {
    // Stalled case handled by poller
    delayMin = 60;
  }

  return new Date(now.getTime() + delayMin * 60 * 1000);
}

export function retryDelay(attempts: number): number {
  // Exponential backoff: 10s, 20s, 40s, 80s, 160s...
  // design says 2x next_check_at delta, cap 2h.
  // We'll use a simpler version for the delay ms return.
  const base = 10 * 1000;
  const delay = base * Math.pow(2, attempts);
  const cap = 2 * 60 * 60 * 1000; // 2h
  return Math.min(delay, cap);
}
