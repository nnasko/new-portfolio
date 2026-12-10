import { NextResponse } from 'next/server';
import { Resend } from 'resend';

// The same limits the contact form at the summit sets on its fields.
const LIMITS = { name: 40, email: 80, message: 400 } as const;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

type Field = keyof typeof LIMITS;

function fail(error: string, status: number): NextResponse {
  return NextResponse.json({ error }, { status });
}

/** Takes a short message from the contact form on the home page and emails it on. */
export async function POST(request: Request): Promise<NextResponse> {
  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return fail('That was not a message.', 400);
  }

  const read = (field: Field): string => {
    const value = typeof body === 'object' && body !== null ? (body as Record<string, unknown>)[field] : undefined;
    return typeof value === 'string' ? value.trim() : '';
  };
  // A name goes into the subject line, where a line break would let someone add headers of their own.
  const name = read('name').replace(/\s+/g, ' ');
  const email = read('email');
  const message = read('message');

  if (!name || !email || !message) return fail('Name, email and message are all needed.', 400);
  if (!EMAIL_PATTERN.test(email)) return fail('That email address does not look right.', 400);
  if (name.length > LIMITS.name || email.length > LIMITS.email || message.length > LIMITS.message) {
    return fail('That is longer than the form allows.', 400);
  }

  // Made here rather than at the top of the file: without a key the client throws as soon as it is created.
  if (!process.env.RESEND_API_KEY) return fail('Email is not set up on this server.', 503);
  const resend = new Resend(process.env.RESEND_API_KEY);

  // Plain text on purpose: nothing a visitor types is ever read as HTML.
  const { error } = await resend.emails.send({
    from: 'Portfolio Contact <contact@atanaskyurkchiev.info>',
    to: process.env.CONTACT_EMAIL ?? 'me@atanaskyurkchiev.info',
    replyTo: email,
    subject: `hello from ${name}`,
    text: `${message}\n\n${name}\n${email}\n\nSent from the summit of the portfolio.`,
  });
  if (error) return fail('The message could not be sent.', 502);

  return NextResponse.json({ ok: true });
}
