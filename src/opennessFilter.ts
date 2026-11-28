// 手张开程度的"容错滤波器"：把摄像头每帧抖来抖去的读数，变成稳定的 0~1
// 0 = 拳头（树），1 = 手掌全开（散到最远）
//
// 六层容错：
// 0. 转手锁：手腕歪超过 15° 或正在转（= 树在转的时候），散开程度完全冻结；
//    手回正、稳住 0.35 秒后才重新读。因为拳头侧过来时，镜头看不清手指，会误以为张开了。
// 1. 模型自己说是拳头 → 直接当 0（之后 0.3 秒内都算拳头）；说是张开手掌 → 至少 0.9
// 2. 取最近 5 帧的中位数，单帧乱跳直接忽略
// 3. 手移动很快时（画面糊、读数不准）先冻结，不跟着变
// 4. 死区：< 25% 一律当拳头，> 85% 一律当全开
// 5. 合拢锁：树合好之后，手要明显张开（> 45%）才开始散
// 最后再限速：散开最快 1.8/秒，合拢最快 3.5/秒，不会一下子炸开

export type OpennessInput = {
  raw: number;            // 手指直度算出来的原始张开度 0~1
  gesture?: string;       // MediaPipe 分类结果，例如 Closed_Fist / Open_Palm
  gestureScore?: number;
  palmX: number; palmY: number; // 手掌中心（已校正画面比例）
  handSize: number;       // 手腕到中指根的距离，用来把移动速度变成"几个手掌/秒"
  twistDeg?: number;      // 手腕歪了几度（0 = 竖直）
  twistVel?: number;      // 正在转的速度 度/秒
  t: number;              // 毫秒
};

const clamp01 = (v: number) => Math.min(1, Math.max(0, v));
const FIST_LIKE = new Set(['Closed_Fist', 'Thumb_Up', 'Thumb_Down']);

export const OPENNESS = {
  medianFrames: 5,
  twistLockDeg: 15,
  twistLockVel: 90,
  twistSettleMs: 350,
  closedBelow: 0.25,
  openAbove: 0.85,
  unlockAbove: 0.45,
  fistHoldMs: 300,
  fastHandSizesPerSec: 2.5,
  freezeMs: 180,
  openRate: 1.8,
  closeRate: 3.5,
};

export class OpennessFilter {
  value = 0;
  lastFiltered = 0;
  frozen = false;
  twistLocked = false;
  private hist: number[] = [];
  private closedLock = true;
  private lastPalm: { x: number; y: number } | null = null;
  private lastT: number | null = null;
  private freezeUntil = 0;
  private fistUntil = 0;
  private twistHoldUntil = 0;

  update(inp: OpennessInput): number {
    const dt = this.lastT === null ? 0 : Math.max(0, (inp.t - this.lastT) / 1000);
    this.lastT = inp.t;

    // 3. 手移动太快 → 冻结一下
    if (this.lastPalm && dt > 0 && inp.handSize > 1e-4) {
      const speed = Math.hypot(inp.palmX - this.lastPalm.x, inp.palmY - this.lastPalm.y) / inp.handSize / dt;
      if (speed > OPENNESS.fastHandSizesPerSec) this.freezeUntil = inp.t + OPENNESS.freezeMs;
    }
    this.lastPalm = { x: inp.palmX, y: inp.palmY };

    // 0. 转手锁：转着的时候不改变散开程度
    const twisting = Math.abs(inp.twistDeg ?? 0) > OPENNESS.twistLockDeg || Math.abs(inp.twistVel ?? 0) > OPENNESS.twistLockVel;
    if (twisting) {
      this.twistHoldUntil = inp.t + OPENNESS.twistSettleMs;
      this.hist = []; // 转的时候的读数都不可信，回正后重新累积
    }
    this.twistLocked = inp.t < this.twistHoldUntil;

    this.frozen = this.twistLocked || inp.t < this.freezeUntil;
    if (this.frozen) return this.value;

    // 1. 用模型的分类结果校正
    let raw = clamp01(inp.raw);
    const score = inp.gestureScore ?? 0;
    const isOpenPalm = inp.gesture === 'Open_Palm' && score > 0.55;
    if (inp.gesture && FIST_LIKE.has(inp.gesture) && score > 0.45) this.fistUntil = inp.t + OPENNESS.fistHoldMs;
    if (isOpenPalm) { this.fistUntil = 0; raw = Math.max(raw, 0.9); }
    else if (inp.t < this.fistUntil) raw = 0;

    // 2. 中位数去掉单帧乱跳
    this.hist.push(raw);
    if (this.hist.length > OPENNESS.medianFrames) this.hist.shift();
    const sorted = [...this.hist].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    this.lastFiltered = med;

    // 5. 合拢锁
    if (this.closedLock && med > OPENNESS.unlockAbove) this.closedLock = false;
    if (!this.closedLock && med < OPENNESS.closedBelow) this.closedLock = true;

    // 4. 死区
    const target = this.closedLock ? 0 : clamp01((med - OPENNESS.closedBelow) / (OPENNESS.openAbove - OPENNESS.closedBelow));

    // 限速
    const step = (target > this.value ? OPENNESS.openRate : OPENNESS.closeRate) * (dt || 1 / 30);
    this.value = target > this.value ? Math.min(target, this.value + step) : Math.max(target, this.value - step);
    return this.value;
  }

  // 手离开镜头：保持现在的样子，只清掉历史
  handLost() {
    this.hist = [];
    this.lastPalm = null;
    this.lastT = null;
    this.freezeUntil = 0;
    this.fistUntil = 0;
    this.twistHoldUntil = 0;
  }
}
