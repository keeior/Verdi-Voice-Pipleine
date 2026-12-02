import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_PIPELINE_URL } from '@/lib/audio-pipeline';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  try {
    const body = await req.json();
    const modalBase = DEFAULT_PIPELINE_URL.replace(/\/+$/, '');

    const res = await fetch(`${modalBase}/v1/audio/speech`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        input: body.input || body.text || '',
        voice: body.voice === 'default' ? 'visionary' : body.voice || 'visionary',
        response_format: body.response_format || 'wav',
      }),
    });

    if (!res.ok) {
      const errText = await res.text();
      return NextResponse.json(
        { error: `TTS ${res.status}: ${errText}` },
        { status: res.status }
      );
    }

    const arrayBuf = await res.arrayBuffer();
    return new Response(arrayBuf, {
      headers: {
        'Content-Type':
          res.headers.get('Content-Type') || 'audio/wav',
      },
    });
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'TTS proxy failed' },
      { status: 500 }
    );
  }
}
