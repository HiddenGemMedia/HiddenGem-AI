// Leaderboard number formatters. All leaderboard DATA is now pulled live from
// /api/v1/leaderboard (see LeaderboardView); the previous static client/subject/
// theme mock arrays were removed.

export function fmt(n: number) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'M'
  if (n >= 1000) return Math.round(n / 1000) + 'K'
  return String(n)
}
export function fmtDollar(n: number) {
  return '$' + (n >= 1000 ? Math.round(n / 1000) + 'K' : String(n))
}
