import { NextRequest, NextResponse } from 'next/server';
import { DEFAULT_PIPELINE_URL } from '@/lib/audio-pipeline';

export const runtime = 'nodejs';
export const maxDuration = 120;

export async function POST(req: NextRequest) {
  try {
    const formData = await req.formData();
    const modalBase = DEFAULT_PIPELINE_URL.replace(/\/+$/, '');

    const res = await fetch(`${modalBase}/v1/audio/transcriptions`, {
      method: 'POST',
      body: formData,
    });

    if (!res.ok) {
      const errText = await res.text();
      return NextResponse.json(
        { error: `STT ${res.status}: ${errText}` },
        { status: res.status }
      );
    }

    const data = await res.json();
    return NextResponse.json(data);
  } catch (err) {
    return NextResponse.json(
      { error: err instanceof Error ? err.message : 'STT proxy failed' },
      { status: 500 }
    );
  }
}
