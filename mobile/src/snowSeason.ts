/** Dec 20 – Jan 2, the same days as the desktop's holiday snow. */
export function isSnowSeason(date: Date = new Date()): boolean {
  const month = date.getMonth();
  const day = date.getDate();
  return (month === 11 && day >= 20) || (month === 0 && day <= 2);
}
