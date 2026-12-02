import { NextRequest } from 'next/server';
import { DEFAULT_PIPELINE_URL } from '@/lib/audio-pipeline';

export const runtime = 'nodejs';
export const maxDuration = 180;

export async function POST(req: NextRequest) {
  const body = await req.json();
  const modalBase = DEFAULT_PIPELINE_URL.replace(/\/+$/, '');

  const res = await fetch(`${modalBase}/v1/translate/speak-stream`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      text: body.text || '',
      source_lang: body.source_lang,
      target_lang: body.target_lang || 'sna_Latn',
      voice: body.voice || 'visionary',
    }),
  });

  return new Response(res.body, {
    status: res.status,
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
    },
  });
}
