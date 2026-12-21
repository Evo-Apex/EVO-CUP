export function createAstraRenderer(canvas: HTMLCanvasElement, laurel?: boolean): {
  draw(yaw: number, tilt: number): void;
  dispose(): void;
};
