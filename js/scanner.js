/**
 * Camera barcode & QR scanner wrapper around vendored html5-qrcode.
 * Tuned for iOS Safari / standalone PWA rear camera scanning.
 */

function createScanner(elementId, mode, tryHarder = false) {
  if (typeof window.Html5Qrcode === 'undefined') {
    throw Object.assign(new Error('Scanner library failed to load.'), { messageKey: 'scannerUnavailable' });
  }

  const F = window.Html5QrcodeSupportedFormats;
  const formatsToSupport = mode === 'qr' ? [F.QR_CODE] : [
    F.CODE_128, F.CODE_39, F.CODE_93, F.ITF, F.EAN_13, F.EAN_8,
    F.UPC_A, F.UPC_E, F.CODABAR, F.PDF_417, F.DATA_MATRIX, F.QR_CODE,
  ];
  return new window.Html5Qrcode(elementId, { formatsToSupport, tryHarder, verbose: false });
}

export async function scanTrackingImage(file) {
  const reader = document.createElement('div');
  reader.id = 'tracking-image-' + crypto.randomUUID();
  reader.hidden = true;
  document.body.append(reader);
  let scanner;
  try {
    scanner = createScanner(reader.id, 'barcode', true);
    return await scanner.scanFile(file, false);
  } finally {
    scanner?.clear();
    reader.remove();
  }
}

export class CameraScanner {
  constructor(elementId) {
    this.elementId = elementId;
    this.session = null;
    this.generation = 0;
    this.shutdown = Promise.resolve();
  }

  async start({ mode = 'barcode', previewHeight = Infinity, onDecode, onError }) {
    const generation = ++this.generation;
    await this.closeSession();
    if (generation !== this.generation) return;

    const instance = createScanner(this.elementId, mode);

    const config = {
      fps: 12,
      qrbox: mode === 'qr'
        ? { width: 230, height: 230 }
        : (width, height) => ({
            width: Math.floor(width * 0.92),
            height: Math.floor(Math.min(height * 0.75, width * 0.42, previewHeight - 16)),
          }),
      disableFlip: false,
      ...(mode === 'qr' ? { aspectRatio: 1.333 } : {
        scanCanvasWidth: 1920,
        videoConstraints: {
          facingMode: { ideal: 'environment' },
          width: { ideal: 1920 },
          height: { ideal: 1080 },
        },
      }),
    };

    const session = { instance, started: null };
    this.session = session;
    session.started = Promise.resolve().then(() => {
      if (this.session !== session) return;
      return instance.start(
        { facingMode: 'environment' },
        config,
        (decodedText) => {
          if (this.session !== session) return;
          if (mode === 'qr') this.playBeep();
          onDecode?.(decodedText);
        },
        () => {}
      );
    });
    try {
      await session.started;
    } catch (err) {
      if (this.session !== session) return;
      await this.closeSession();
      if (generation !== this.generation) return;
      const error = friendlyCameraError(err);
      onError?.(error);
      throw error;
    }
  }

  async stop() {
    ++this.generation;
    await this.closeSession();
  }

  closeSession() {
    const session = this.session;
    if (session) {
      this.session = null;
      this.shutdown = this.releaseSession(session);
    }
    return this.shutdown;
  }

  async releaseSession({ instance, started }) {
    try {
      await started;
      await instance.stop();
    } catch {
      // Startup may have failed or been cancelled before opening the camera.
    }
    try {
      await instance.clear();
    } catch {
      // The camera view can already be detached.
    }
  }

  playBeep() {
    try {
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.value = 1040;
      gain.gain.value = 0.08;
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start();
      osc.stop(ctx.currentTime + 0.09);
      osc.addEventListener('ended', () => ctx.close().catch(() => {}), { once: true });
    } catch {
      // Ignore audio errors on muted devices.
    }
  }
}

function friendlyCameraError(err) {
  const cameraUnavailable = ['NotAllowedError', 'NotFoundError'].includes(err?.name) || !window.isSecureContext;
  return Object.assign(new Error(cameraUnavailable ? 'Camera unavailable.' : 'Unable to start camera scanner.'), {
    messageKey: cameraUnavailable ? 'cameraUnavailable' : 'scannerUnavailable',
  });
}
