const COLUMN = 6;
/** Roughly how long a panel takes to fill, whatever its size. */
const FILL_SECONDS = 90;
const MELT_SECONDS = 5;

/** Snow settled along the bottom of a panel. It builds up where flakes land,
 *  melts away once it averages `depth` pixels, then starts again. */
export class SnowPile {
  private landed: number[] = [];
  private shown: number[] = [];
  private bump = 0;
  private width = 0;
  private depth = 0;
  melting = false;

  /** `landingsPerSecond` sets how much each flake adds. A resize keeps the snow. */
  resize(width: number, depth: number, landingsPerSecond: number): void {
    const count = Math.max(2, Math.ceil(width / COLUMN) + 1);
    const refit = (old: number[]) => Array.from({ length: count }, (_, i) =>
      Math.min(depth * 1.5, old[Math.round((i / (count - 1)) * (old.length - 1))] ?? 0));
    this.landed = refit(this.landed);
    this.shown = refit(this.shown);
    this.width = width;
    this.depth = depth;
    this.bump = (count * depth) / Math.max(1, landingsPerSecond * FILL_SECONDS);
  }

  heightAt(x: number): number {
    return this.shown[Math.max(0, Math.min(this.shown.length - 1, Math.round(x / COLUMN)))] ?? 0;
  }

  /** A flake came to rest at `x`: spread it into a low mound. */
  land(x: number): void {
    if (this.melting) return;
    const reach = 12;
    const centre = Math.max(0, Math.min(this.landed.length - 1, Math.round(x / COLUMN)));
    const mound: [number, number][] = [];
    let total = 0;
    for (let i = Math.max(0, centre - reach); i <= Math.min(this.landed.length - 1, centre + reach); i += 1) {
      const share = Math.exp(-(((i - centre) / 5) ** 2));
      mound.push([i, share]);
      total += share;
    }
    for (const [i, share] of mound) {
      this.landed[i] = Math.min(this.depth * 1.5, this.landed[i] + (share / total) * this.bump);
    }
    // Loose snow slides, so drifts keep gentle slopes instead of towers and gaps.
    for (let pass = 0; pass < 8; pass += 1) {
      this.landed = this.landed.map((h, i, all) => h + 0.25 * ((all[i - 1] ?? h) - 2 * h + (all[i + 1] ?? h)));
    }
    if (this.landed.reduce((sum, h) => sum + h, 0) / this.landed.length >= this.depth) this.melting = true;
  }

  step(dt: number): void {
    if (this.melting) {
      const loss = ((this.depth * 1.5) / MELT_SECONDS) * dt;
      this.shown = this.shown.map((h) => Math.max(0, h - loss));
      if (this.shown.every((h) => h === 0)) {
        this.landed.fill(0);
        this.melting = false;
      }
      return;
    }
    // Ease towards the settled height, so a landing swells rather than jumps.
    const ease = Math.min(1, dt * 1.5);
    this.shown = this.shown.map((h, i) => h + (this.landed[i] - h) * ease);
  }

  draw(ctx: CanvasRenderingContext2D, height: number, rgb: string, alpha: number, left = 0): void {
    if (this.shown.every((h) => h < 0.1)) return;
    // Brightest along the top, fading into the panel below.
    const fill = ctx.createLinearGradient(0, height - this.depth * 1.3, 0, height);
    fill.addColorStop(0, `rgba(${rgb}, ${alpha})`);
    fill.addColorStop(1, `rgba(${rgb}, ${alpha * 0.3})`);
    ctx.fillStyle = fill;
    ctx.beginPath();
    ctx.moveTo(-left, height);
    this.shown.forEach((h, i) => ctx.lineTo(Math.min(this.width, i * COLUMN) - left, height - h));
    ctx.lineTo(this.width - left, height);
    ctx.closePath();
    ctx.fill();
  }
}

/** Each canvas clips the same viewport-wide drift. Sample snowfall across the
 * whole window so overlapping panels don't double the rate and hidden areas
 * still accumulate snow before a divider moves. */
export class WindowSnow {
  readonly pile = new SnowPile();
  private width = 0;
  private lastFrame: number | undefined;
  private pending = 0;

  advance(frameMs: number, width: number): void {
    if (frameMs === this.lastFrame) return;
    const dt = this.lastFrame === undefined ? 0 : Math.min(0.08, (frameMs - this.lastFrame) / 1000);
    this.lastFrame = frameMs;
    const rate = width / 400;
    if (width !== this.width) {
      this.width = width;
      this.pile.resize(width, 22, rate);
    }
    this.pending += dt * rate;
    while (this.pending >= 1) {
      this.pile.land(Math.random() * width);
      this.pending -= 1;
    }
    this.pile.step(dt);
  }
}
