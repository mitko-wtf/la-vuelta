// Globals loaded from the CDN in comercio.html.

declare const lucide: { createIcons(opts?: { attrs?: Record<string, string | number> }): void } | undefined;

type QRCodeModel = {
  addData(data: string, mode?: string): void;
  make(): void;
  getModuleCount(): number;
  isDark(row: number, col: number): boolean;
};
declare const qrcode: ((typeNumber: number, errorCorrectionLevel: "L" | "M" | "Q" | "H") => QRCodeModel) | undefined;
