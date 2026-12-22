/**
 * 画不动时自动降分辨率。只看出图间隔：连着一阵子慢，就把像素数降一档；
 * 降了两档也没变快，说明瓶颈不在这儿（省电模式锁了 30 帧之类），恢复原样，不再折腾。
 */
export class Governor {
  scale = 1;
  private sum = 0;
  private n = 0;
  private skip = 0;
  private before = 0;
  private wasted = 0;
  private off = false;

  constructor(
    private slow = 24,
    private window = 45,
    private min = 0.55,
  ) {}

  /** 每画一帧报一次间隔（毫秒）；返回真表示 scale 变了，要重设画布 */
  push(ms: number): boolean {
    if (this.off || ms > 250) return false; // 切走标签页、卡在加载，不算
    if (this.skip > 0) {
      this.skip--; // 刚换过大小、刚换场景，头几帧不准
      return false;
    }
    this.sum += ms;
    if (++this.n < this.window) return false;
    const avg = this.sum / this.n;
    this.sum = this.n = 0;
    if (this.before) {
      this.wasted = avg > this.before * 0.95 ? this.wasted + 1 : 0;
      if (this.wasted >= 2) {
        this.off = true;
        this.scale = 1;
        return true;
      }
    }
    this.before = 0;
    if (avg <= this.slow || this.scale <= this.min) return false;
    this.before = avg;
    this.scale = Math.max(this.min, this.scale * 0.84);
    this.skip = 12;
    return true;
  }

  /** 换场景了，前面攒的数作废 */
  settle() {
    this.sum = this.n = this.before = 0;
    this.skip = 30;
  }
}
