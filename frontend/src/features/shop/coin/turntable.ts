import type { createCoinRenderer } from "./renderer";

const home = -0.355;
const tilt = 0.075;

// 一次短暂的进场转动；交互结束即停帧，离开可视区不占用动画帧。
export function mountCoin(canvas: HTMLCanvasElement, onReady: (ready: boolean) => void) {
  if (!window.WebGL2RenderingContext) return;
  const button = canvas.parentElement!;
  const motion = matchMedia("(prefers-reduced-motion: reduce)");
  const events = new AbortController();
  const listeners = { signal: events.signal };
  let renderer: ReturnType<typeof createCoinRenderer> | undefined;
  let visible = false;
  let loading = false;
  let frame = 0;
  let yaw = home;
  let pitch = tilt;
  let drag: { id: number; x: number; y: number; yaw: number; pitch: number } | null = null;
  let moved = false;
  let turn: { start: number; duration: number; from: number; to: number; pitch: number } | null = null;

  function request() {
    if (visible && renderer && !frame) frame = requestAnimationFrame(draw);
  }
  function draw(now: number) {
    frame = 0;
    if (!visible) return;
    if (turn) {
      const progress = motion.matches ? 1 : Math.min(1, Math.max(0, (now - turn.start) / turn.duration));
      const ease = (1 - Math.cos(Math.PI * progress)) / 2;
      yaw = turn.from + (turn.to - turn.from) * ease;
      pitch = turn.pitch + (tilt - turn.pitch) * ease;
      if (progress === 1) turn = null;
      else request();
    }
    renderer?.draw(yaw, pitch);
  }
  function rotate(to: number, duration: number) {
    turn = { start: performance.now(), duration, from: yaw, to, pitch };
    request();
  }

  button.addEventListener("pointerdown", (event) => {
    if (event.button !== 0 || !event.isPrimary) return;
    button.setPointerCapture(event.pointerId);
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, yaw, pitch };
    moved = false;
    turn = null;
  }, listeners);
  button.addEventListener("pointermove", (event) => {
    if (!drag || drag.id !== event.pointerId) return;
    const x = event.clientX - drag.x;
    const y = event.clientY - drag.y;
    if (!moved && Math.hypot(x, y) < 4) return;
    moved = true;
    const scale = Math.PI / Math.max(button.clientWidth, 1);
    yaw = drag.yaw + x * scale * 1.35;
    pitch = Math.max(-1.15, Math.min(1.15, drag.pitch + y * scale));
    request();
  }, listeners);
  button.addEventListener("lostpointercapture", () => { drag = null; }, listeners);
  button.addEventListener("click", (event) => {
    if (event.detail && moved) return;
    const side = Math.round(yaw / Math.PI) + 1;
    rotate(side * Math.PI + (side % 2 ? -home : home), 740);
  }, listeners);
  button.addEventListener("keydown", (event) => {
    if (event.key === "ArrowLeft" || event.key === "ArrowRight") {
      event.preventDefault();
      rotate((turn?.to ?? yaw) + (event.key === "ArrowLeft" ? -1 : 1) * Math.PI / 10, 175);
    }
    if (event.key === "Home") {
      event.preventDefault();
      rotate(Math.round(yaw / (2 * Math.PI)) * 2 * Math.PI + home, 440);
    }
  }, listeners);

  const resize = new ResizeObserver(request);
  const viewport = new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    if (!visible || events.signal.aborted) return;
    if (loading) return request();
    loading = true;
    import("./renderer").then(({ createCoinRenderer }) => {
      if (events.signal.aborted) return;
      renderer = createCoinRenderer(canvas);
      if (!motion.matches) {
        yaw = -0.78;
        pitch = -0.11;
        rotate(home, 1800);
      }
      renderer.draw(yaw, pitch);
      onReady(true);
    }).catch(fallback);
  });

  function cleanup() {
    events.abort();
    viewport.disconnect();
    resize.disconnect();
    cancelAnimationFrame(frame);
    renderer?.dispose();
    renderer = undefined;
  }
  function fallback() {
    if (events.signal.aborted) return;
    cleanup();
    onReady(false);
  }
  canvas.addEventListener("webglcontextlost", fallback, listeners);
  viewport.observe(canvas);
  resize.observe(canvas);
  return cleanup;
}
