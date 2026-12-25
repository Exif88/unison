// Reads QR codes with Apple's own decoder, which knows nothing of js/ui/qr.js (a script, because it needs no compiler):
//   osascript -l JavaScript dev/test/qr-decode.jxa.js a.png b.png …
// Returns JSON, one entry per picture: { message, version, level, mask } or null.
ObjC.import('CoreImage');
ObjC.import('Foundation');

function run(paths) {
  const detector = $.CIDetector.detectorOfTypeContextOptions('CIDetectorTypeQRCode', $(), $({ CIDetectorAccuracy: 'CIDetectorAccuracyHigh' }));
  return JSON.stringify(paths.map(path => {
    const image = $.CIImage.imageWithContentsOfURL($.NSURL.fileURLWithPath(path));
    const found = detector.featuresInImage(image);
    if (!found.count) return null;
    const code = found.objectAtIndex(0);
    const d = code.symbolDescriptor;
    return {
      message: ObjC.unwrap(code.messageString),
      version: Number(d.symbolVersion),
      level: String.fromCharCode(Number(d.errorCorrectionLevel)),
      mask: Number(d.maskPattern),
    };
  }));
}
