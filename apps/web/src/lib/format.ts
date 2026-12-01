/** "just now", "3 min ago", "2 h ago", "1 d ago" */
export function timeAgo(timestamp: number, now: number = Date.now()): string {
  const seconds = Math.max(0, Math.round((now - timestamp) / 1000));
  if (seconds < 45) return 'just now';
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  return `${Math.round(hours / 24)} d ago`;
}

/** "1s", "8s", "10s" */
export function formatDuration(durationMs: number): string {
  return `${Math.max(1, Math.round(durationMs / 1000))}s`;
}
