import { NextResponse } from 'next/server';
import { CONTACT, EDUCATION, EXPERIENCE, EXTRAS, type Entry } from '../../../cv/content';

// A bare, printable copy of the CV. The PDF generator (app/api/cv/generate) opens this page in a
// headless browser and prints it, and public/cv.pdf is a saved print of it.
// It is laid out like the PDF the words come from, and reads the same content file as /cv.

function escapeHtml(text: string): string {
  return text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function entryHtml(entry: Entry): string {
  const points = entry.points.map((point) => `<li>${escapeHtml(point)}</li>`).join('');
  return `
        <article>
          <div class="row"><strong>${escapeHtml(entry.place)}</strong><span>${escapeHtml(entry.location)}</span></div>
          <div class="row"><em>${escapeHtml(entry.role)}</em><span>${escapeHtml(entry.dates)}</span></div>
          ${points ? `<ul>${points}</ul>` : ''}
        </article>`;
}

function generateCVHTML(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Atanas Kyurkchiev - CV</title>
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <style>
    @import url('https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,600;0,700;1,400&display=swap');
    @page { size: A4; margin: 14mm; }
    * { margin: 0; padding: 0; box-sizing: border-box; }
    body { font-family: 'Inter', sans-serif; font-size: 10.5pt; line-height: 1.45; background: #ffffff; color: #111111; }
    .container { max-width: 800px; margin: 0 auto; padding: 2rem; }
    header { text-align: center; }
    h1 { font-size: 22pt; font-weight: 700; }
    .contact { margin-top: 0.4rem; font-size: 9.5pt; }
    .contact span + span { margin-left: 0.75rem; padding-left: 0.75rem; border-left: 1px solid #999999; }
    section { margin-top: 1.2rem; }
    h2 { font-size: 11pt; font-weight: 700; letter-spacing: 0.06em; text-transform: uppercase; border-bottom: 1.5px solid #111111; padding-bottom: 0.15rem; margin-bottom: 0.5rem; }
    article { margin-bottom: 0.7rem; break-inside: avoid; }
    .row { display: flex; justify-content: space-between; gap: 1.5rem; }
    .row span { flex-shrink: 0; }
    ul { margin: 0.25rem 0 0 1.3rem; }
    li { margin-bottom: 0.15rem; }
    .extras p { margin-bottom: 0.2rem; }
    @media print { .container { padding: 0; } }
  </style>
</head>
<body>
  <div class="container">
    <header>
      <h1>Atanas Kyurkchiev</h1>
      <p class="contact">${CONTACT.map((item) => `<span>${escapeHtml(item.text)}</span>`).join('')}</p>
    </header>

    <section>
      <h2>Education</h2>${EDUCATION.map(entryHtml).join('')}
    </section>

    <section>
      <h2>Work Experience</h2>${EXPERIENCE.map(entryHtml).join('')}
    </section>

    <section class="extras">
      <h2>Additional Information</h2>
      ${EXTRAS.map((extra) => `<p><strong>${escapeHtml(extra.label)}:</strong> ${escapeHtml(extra.text)}</p>`).join('\n      ')}
    </section>
  </div>
</body>
</html>`;
}

export async function GET(): Promise<NextResponse> {
  return new NextResponse(generateCVHTML(), {
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
    },
  });
}
