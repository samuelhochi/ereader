/** Direkter Zugriff auf die Kamera für Serienaufnahmen. */

interface PhotoCapture { takePhoto(): Promise<Blob> }
type PhotoCaptureClass = new (track: MediaStreamTrack) => PhotoCapture;

const BACK: MediaTrackConstraints = { facingMode: 'environment', width: { ideal: 3840 }, height: { ideal: 2160 } };
/** Kombinierte Kameras wechseln nahe am Buch selbst auf das Objektiv, das dort scharf stellt. */
const COMBINED = /(dual|triple|zwei|drei)/i;

export async function openCamera(): Promise<MediaStream> {
  const stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: BACK });
  try {
    const track = stream.getVideoTracks()[0];
    const devices = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'videoinput');
    const better = devices.find((d) => COMBINED.test(d.label) && /(back|rück|hinter)/i.test(d.label));
    if (track && better && !COMBINED.test(track.label)) {
      const { facingMode: _, ...size } = BACK;
      stream.getTracks().forEach((t) => t.stop());
      return await navigator.mediaDevices.getUserMedia({ audio: false, video: { ...size, deviceId: { exact: better.deviceId } } });
    }
  } catch {
    if (stream.getVideoTracks()[0]?.readyState !== 'live') return navigator.mediaDevices.getUserMedia({ audio: false, video: BACK });
  }
  return stream;
}

/** Summe der Helligkeitssprünge. Vergleicht Bilder derselben Szene, je höher desto schärfer. */
function detail(context: CanvasRenderingContext2D, width: number, height: number): number {
  const size = Math.min(700, width, height);
  const { data } = context.getImageData((width - size) >> 1, (height - size) >> 1, size, size);
  let sum = 0;
  for (let i = 0; i + 8 < data.length; i += 8) sum += (data[i + 1]! - data[i + 5]!) ** 2;
  return sum;
}

const toJpeg = (canvas: HTMLCanvasElement) => new Promise<Blob>((resolve, reject) =>
  canvas.toBlob((b) => (b ? resolve(b) : reject(new Error('Das Foto konnte nicht gespeichert werden.'))), 'image/jpeg', 0.95));

/** Nimmt ein Foto in voller Auflösung auf, sonst das schärfste aus mehreren Videobildern. */
export async function takePhoto(video: HTMLVideoElement): Promise<Blob> {
  const track = (video.srcObject as MediaStream | null)?.getVideoTracks()[0];
  const Still = (window as { ImageCapture?: PhotoCaptureClass }).ImageCapture;
  if (track && Still) {
    try {
      const photo = await Promise.race([
        new Still(track).takePhoto(),
        new Promise<never>((_, reject) => setTimeout(() => reject(new Error('Zeit abgelaufen')), 4000)),
      ]);
      if (photo.size > 0) return photo;
    } catch { /* weiter mit dem Videobild */ }
  }
  const make = () => {
    const canvas = document.createElement('canvas');
    canvas.width = video.videoWidth;
    canvas.height = video.videoHeight;
    return canvas;
  };
  let best = make();
  let next = make();
  let score = -1;
  for (let i = 0; i < 6; i++) {
    const context = next.getContext('2d', { willReadFrequently: true })!;
    context.drawImage(video, 0, 0);
    const value = detail(context, next.width, next.height);
    if (value > score) { score = value; [best, next] = [next, best]; }
    await new Promise((resolve) => setTimeout(resolve, 90));
  }
  const blob = await toJpeg(best);
  best.width = best.height = next.width = next.height = 0;
  return blob;
}
