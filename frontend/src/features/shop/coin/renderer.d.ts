export function createCoinRenderer(canvas: HTMLCanvasElement): {
  draw(yaw: number, tilt: number): void;
  dispose(): void;
};
