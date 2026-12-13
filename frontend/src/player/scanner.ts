// Camera QR scanning. Uses the browser's BarcodeDetector where it exists
// (Chrome on Android) and jsQR from jsDelivr everywhere else (iPhone).

import { loadScript } from "./ui";

export type ScanHit = { kind: "local"; slug: string; token?: string } | { kind: "compra"; code: string } | { kind: "invita"; address: string };

/** What a La Vuelta QR means: shop sticker, cashier code, or invite. */
export function parseScan(text: string): ScanHit | null {
  const raw = text.trim();
  if (/^\d{6}$/.test(raw)) return { kind: "compra", code: raw };
  let params: URLSearchParams | null = null;
  try {
    params = new URL(raw, location.origin).searchParams;
  } catch {
    return null;
  }
  const local = params.get("local");
  if (local) return { kind: "local", slug: local, token: params.get("t") ?? undefined };
  const compra = params.get("compra");
  if (compra && /^\d{6}$/.test(compra)) return { kind: "compra", code: compra };
  const invita = params.get("invita");
  if (invita) return { kind: "invita", address: invita };
  return null;
}

type Detector = { detect(src: CanvasImageSource): Promise<{ rawValue: string }[]> };
type JsQR = (data: Uint8ClampedArray, w: number, h: number, o?: { inversionAttempts?: string }) => { data: string } | null;

const JSQR_URL = "https://cdn.jsdelivr.net/npm/jsqr@1.4.0/dist/jsQR.js";

export const cameraSupported = () => !!navigator.mediaDevices?.getUserMedia && window.isSecureContext;

export async function cameraAlreadyAllowed(): Promise<boolean> {
  try {
    const p = await navigator.permissions.query({ name: "camera" as PermissionName });
    return p.state === "granted";
  } catch {
    return false;
  }
}

export class Scanner {
  private stream: MediaStream | null = null;
  private timer = 0;
  private busy = false;
  private detector: Detector | null = null;
  private jsqr: JsQR | null = null;
  private canvas = document.createElement("canvas");
  paused = false;

  constructor(private video: HTMLVideoElement, private onText: (text: string) => void) {}

  get running() {
    return !!this.stream;
  }

  async start() {
    if (this.stream) return;
    // Decoder first (in parallel with the permission prompt).
    const decoderReady = this.prepareDecoder();
    this.stream = await navigator.mediaDevices.getUserMedia({
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
      audio: false,
    });
    this.video.srcObject = this.stream;
    this.video.setAttribute("playsinline", "");
    this.video.muted = true;
    await this.video.play().catch(() => undefined);
    await decoderReady;
    this.loop();
  }

  stop() {
    clearTimeout(this.timer);
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.video.srcObject = null;
  }

  async torch(on: boolean): Promise<boolean> {
    const track = this.stream?.getVideoTracks()[0];
    if (!track) return false;
    try {
      await track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
      return true;
    } catch {
      return false;
    }
  }

  private async prepareDecoder() {
    const BD = (window as unknown as { BarcodeDetector?: { new (o: object): Detector; getSupportedFormats(): Promise<string[]> } }).BarcodeDetector;
    if (BD) {
      try {
        if ((await BD.getSupportedFormats()).includes("qr_code")) {
          this.detector = new BD({ formats: ["qr_code"] });
          return;
        }
      } catch {
        /* fall through to jsQR */
      }
    }
    await loadScript(JSQR_URL);
    this.jsqr = (window as unknown as { jsQR: JsQR }).jsQR;
  }

  private loop = () => {
    if (!this.stream) return;
    this.timer = window.setTimeout(async () => {
      if (!this.paused && !this.busy && this.video.readyState >= 2) {
        this.busy = true;
        try {
          const text = await this.decode();
          if (text) this.onText(text);
        } catch {
          /* keep scanning */
        }
        this.busy = false;
      }
      this.loop();
    }, 160);
  };

  private async decode(): Promise<string | null> {
    if (this.detector) {
      const codes = await this.detector.detect(this.video);
      return codes[0]?.rawValue ?? null;
    }
    if (!this.jsqr) return null;
    const vw = this.video.videoWidth;
    const vh = this.video.videoHeight;
    if (!vw || !vh) return null;
    const scale = Math.min(1, 640 / Math.max(vw, vh));
    const w = Math.round(vw * scale);
    const h = Math.round(vh * scale);
    this.canvas.width = w;
    this.canvas.height = h;
    const ctx = this.canvas.getContext("2d", { willReadFrequently: true })!;
    ctx.drawImage(this.video, 0, 0, w, h);
    const img = ctx.getImageData(0, 0, w, h);
    return this.jsqr(img.data, w, h, { inversionAttempts: "dontInvert" })?.data ?? null;
  }
}
