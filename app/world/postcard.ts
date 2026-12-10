import { SECRETS } from './content';
import { countFound } from './eggs';

// Turns a picture of the scene into a postcard and saves it. The card is laid out like one that
// has been through the post: the view on cream card, the greeting standing on it in the same
// white letters with green sides as the words in the world, a stamp in the corner and a postmark
// struck across it with today's date.

/** A 6 by 4 card. A phone, held upright, gets it stood on end. */
const LONG = 1800;
const SHORT = 1200;
const MARGIN = 60;
// The bare card under the picture, where the date and the address go.
const STRIP = 132;

const CARD = '#F4ECD8';
const INK = '#14432F';
const SIDES = '#0F5A3C';

type Pen = CanvasRenderingContext2D;

/** Specks of lighter and darker card, so the border reads as paper and not as a flat fill. */
function grain(pen: Pen, width: number, height: number): void {
  for (let i = 0; i < 9000; i++) {
    pen.fillStyle = Math.random() > 0.5 ? 'rgba(255, 255, 255, 0.06)' : 'rgba(90, 60, 20, 0.035)';
    pen.fillRect(Math.random() * width, Math.random() * height, 2, 2);
  }
}

/** Lettering with a thick side to it, drawn as a stack of copies stepping down and to the right. */
function standing(pen: Pen, lines: string[], x: number, y: number, size: number, font: string): void {
  pen.save();
  pen.translate(x, y);
  // Tilted uphill, the way the lines of a hand-lettered card run.
  pen.rotate(-0.07);
  pen.font = `italic 900 ${size}px ${font}`;
  pen.textBaseline = 'alphabetic';
  const depth = Math.round(size * 0.085);
  lines.forEach((line, row) => {
    const top = (row - (lines.length - 1)) * size * 0.92;
    // A soft shadow on the picture under the whole block of letters.
    pen.shadowColor = 'rgba(6, 30, 20, 0.45)';
    pen.shadowBlur = size * 0.22;
    pen.shadowOffsetY = size * 0.1;
    pen.fillStyle = SIDES;
    pen.fillText(line, depth, top + depth);
    pen.shadowColor = 'transparent';
    for (let step = depth - 1; step > 0; step--) pen.fillText(line, step, top + step);
    pen.fillStyle = '#FFFFFF';
    pen.fillText(line, 0, top);
  });
  pen.restore();
}

/** Words bent round a circle, along the top of it or along the bottom. */
function ringed(pen: Pen, words: string, radius: number, top: boolean): void {
  const letters = [...words];
  const widths = letters.map((letter) => pen.measureText(letter).width + 3);
  let angle = -widths.reduce((sum, width) => sum + width, 0) / 2 / radius;
  letters.forEach((letter, i) => {
    angle += widths[i] / 2 / radius;
    pen.save();
    // Along the bottom the turn runs the other way, so the words still read left to right.
    pen.rotate(top ? angle : -angle);
    pen.fillText(letter, 0, top ? -radius : radius);
    pen.restore();
    angle += widths[i] / 2 / radius;
  });
}

/** The cancellation: a ring with the place and the date in it, and wavy lines trailing off to one side. */
function postmark(pen: Pen, x: number, y: number, font: string, now: Date): void {
  pen.save();
  pen.translate(x, y);
  pen.rotate(-0.16);
  // Ink soaks into what is under it. Multiplying gives that, where plain paint would sit on top.
  pen.globalCompositeOperation = 'multiply';
  pen.globalAlpha = 0.82;
  pen.strokeStyle = INK;
  pen.fillStyle = INK;
  pen.lineWidth = 5;
  pen.beginPath();
  pen.arc(0, 0, 104, 0, Math.PI * 2);
  pen.stroke();
  pen.lineWidth = 2.5;
  pen.beginPath();
  pen.arc(0, 0, 66, 0, Math.PI * 2);
  pen.stroke();

  pen.textAlign = 'center';
  pen.textBaseline = 'middle';
  pen.font = `600 25px ${font}`;
  ringed(pen, 'the trail', 85, true);
  ringed(pen, 'norwich', 85, false);
  pen.font = `700 34px ${font}`;
  pen.fillText(now.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' }).toLowerCase(), 0, -15);
  pen.font = `500 26px ${font}`;
  pen.fillText(String(now.getFullYear()), 0, 21);

  // The wavy bars a franking machine leaves beside the ring.
  pen.lineWidth = 4.5;
  for (let bar = 0; bar < 5; bar++) {
    pen.beginPath();
    for (let step = 0; step <= 40; step++) {
      const px = -122 - step * 6.5;
      const py = (bar - 2) * 27 + Math.sin(step * 0.55) * 7;
      if (step === 0) pen.moveTo(px, py);
      else pen.lineTo(px, py);
    }
    pen.stroke();
  }
  pen.restore();
}

/** A postage stamp of the mountain, with the row of half holes a torn-off stamp has round its edge. */
function stamp(): HTMLCanvasElement {
  const width = 196;
  const height = 240;
  const edge = 16;
  const sheet = document.createElement('canvas');
  sheet.width = width;
  sheet.height = height;
  const pen = sheet.getContext('2d');
  if (!pen) return sheet;

  pen.fillStyle = '#FFFBF0';
  pen.fillRect(0, 0, width, height);
  // The little picture: sky, sun, the mountain with its snow and its flag, and two green hills.
  pen.save();
  pen.beginPath();
  pen.rect(edge, edge, width - edge * 2, height - edge * 2);
  pen.clip();
  pen.fillStyle = '#BCE2F1';
  pen.fillRect(0, 0, width, height);
  pen.fillStyle = '#FFD84D';
  pen.beginPath();
  pen.arc(54, 62, 17, 0, Math.PI * 2);
  pen.fill();
  const shape = (colour: string, points: number[][]): void => {
    pen.fillStyle = colour;
    pen.beginPath();
    points.forEach(([px, py], i) => (i === 0 ? pen.moveTo(px, py) : pen.lineTo(px, py)));
    pen.fill();
  };
  shape('#8D959E', [[36, 190], [112, 64], [188, 190]]);
  shape('#737B85', [[112, 64], [188, 190], [128, 190]]);
  shape('#FFFFFF', [[112, 64], [89, 102], [103, 95], [113, 108], [124, 96], [135, 102]]);
  shape('#3F9A58', [[0, 240], [0, 168], [62, 142], [130, 240]]);
  shape('#2F7D49', [[70, 240], [150, 160], [196, 180], [196, 240]]);
  pen.strokeStyle = '#5A3A22';
  pen.lineWidth = 2.5;
  pen.beginPath();
  pen.moveTo(112, 66);
  pen.lineTo(112, 44);
  pen.stroke();
  shape('#E5482F', [[113, 44], [130, 50], [113, 56]]);
  pen.restore();

  // The holes: bites out of the edge, all the way round.
  pen.globalCompositeOperation = 'destination-out';
  const bite = (px: number, py: number): void => {
    pen.beginPath();
    pen.arc(px, py, 6, 0, Math.PI * 2);
    pen.fill();
  };
  for (let px = 8; px < width; px += 18) {
    bite(px, 0);
    bite(px, height);
  }
  for (let py = 12; py < height; py += 18) {
    bite(0, py);
    bite(width, py);
  }
  return sheet;
}

/**
 * Draws the postcard and hands it to the browser as a download.
 * `picture` is the scene as a data URL, and `font` is the CSS font family to letter it in.
 */
export async function savePostcard(picture: string, font: string): Promise<void> {
  const image = new Image();
  image.src = picture;
  // The lettering is drawn straight away, so the heavy italic has to be loaded first. If it will
  // not load, the card is still worth having in whatever face the browser falls back to.
  await Promise.all([image.decode(), document.fonts.load(`italic 900 100px ${font}`).catch(() => [])]);

  const upright = image.height > image.width;
  const canvas = document.createElement('canvas');
  canvas.width = upright ? SHORT : LONG;
  canvas.height = upright ? LONG : SHORT;
  const pen = canvas.getContext('2d');
  if (!pen) return;
  const { width, height } = canvas;

  pen.fillStyle = CARD;
  pen.fillRect(0, 0, width, height);
  grain(pen, width, height);

  // The picture fills its window and is cropped to it, whatever shape the screen was.
  const frame = { x: MARGIN, y: MARGIN, w: width - MARGIN * 2, h: height - MARGIN - STRIP };
  const fill = Math.max(frame.w / image.width, frame.h / image.height);
  const crop = { w: frame.w / fill, h: frame.h / fill };
  pen.save();
  pen.beginPath();
  pen.roundRect(frame.x, frame.y, frame.w, frame.h, 16);
  pen.clip();
  pen.drawImage(
    image,
    (image.width - crop.w) / 2, (image.height - crop.h) / 2, crop.w, crop.h,
    frame.x, frame.y, frame.w, frame.h,
  );
  pen.restore();
  // A fine line round the picture, the edge a print leaves on the card.
  pen.strokeStyle = 'rgba(20, 67, 47, 0.35)';
  pen.lineWidth = 2;
  pen.beginPath();
  pen.roundRect(frame.x, frame.y, frame.w, frame.h, 16);
  pen.stroke();

  standing(pen, ['greetings from', 'the trail'], frame.x + 56, frame.y + frame.h - 70, upright ? 118 : 156, font);

  // The stamp, stuck on a little crooked and hanging over the corner of the picture.
  pen.save();
  pen.translate(width - MARGIN - 86, MARGIN + 118);
  pen.rotate(0.05);
  pen.shadowColor = 'rgba(0, 0, 0, 0.3)';
  pen.shadowBlur = 14;
  pen.shadowOffsetY = 5;
  pen.drawImage(stamp(), -98, -120);
  pen.restore();
  const now = new Date();
  postmark(pen, width - MARGIN - 236, MARGIN + 152, font, now);

  // Along the bottom: when it was sent and how much of the trail the sender had found, then where from.
  const base = height - STRIP / 2 + 6;
  const sent = now.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' }).toLowerCase();
  pen.fillStyle = INK;
  pen.textBaseline = 'middle';
  pen.textAlign = 'left';
  pen.font = `italic 500 ${upright ? 30 : 38}px ${font}`;
  // On a tall card the two would run into each other on one line, so they share the strip as two.
  pen.fillText(`${sent}, ${countFound(SECRETS)} of ${SECRETS.length} secrets found`, MARGIN + 6, upright ? base - 22 : base);
  pen.textAlign = 'right';
  pen.font = `400 ${upright ? 26 : 32}px ${font}`;
  pen.fillText(window.location.host, width - MARGIN - 6, upright ? base + 22 : base);

  const link = document.createElement('a');
  link.download = 'postcard-from-the-trail.jpg';
  link.href = canvas.toDataURL('image/jpeg', 0.92);
  link.click();
}
