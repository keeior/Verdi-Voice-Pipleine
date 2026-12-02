import { NextResponse } from 'next/server';
import { DEFAULT_PIPELINE_URL, VOICE_PROFILES } from '@/lib/audio-pipeline';

export const runtime = 'nodejs';

export async function GET() {
  try {
    const modalBase = DEFAULT_PIPELINE_URL.replace(/\/+$/, '');
    const res = await fetch(`${modalBase}/v1/voices`);
    if (res.ok) {
      const data = await res.json();
      return NextResponse.json(data);
    }
  } catch {
    // fallback to known voices
  }
  return NextResponse.json({
    voices: VOICE_PROFILES.map((v) => v.id),
    default: 'visionary',
  });
}
