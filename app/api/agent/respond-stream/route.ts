import { NextRequest } from 'next/server';
import { DEFAULT_PIPELINE_URL } from '@/lib/audio-pipeline';

export const runtime = 'nodejs';
export const maxDuration = 300;

export async function POST(req: NextRequest) {
  const modalBase = DEFAULT_PIPELINE_URL.replace(/\/+$/, '');
  const contentType = req.headers.get('content-type') || 'application/json';

  const bodyBytes = await req.arrayBuffer();

  const modalRes = await fetch(`${modalBase}/v1/agent/respond-stream`, {
    method: 'POST',
    headers: {
      'Content-Type': contentType,
      Accept: 'text/event-stream',
    },
    body: bodyBytes,
  });

  if (!modalRes.ok || !modalRes.body) {
    const errText = await modalRes.text().catch(() => 'Modal pipeline request failed');
    return new Response(
      `data: ${JSON.stringify({ type: 'error', message: `Modal HTTP ${modalRes.status}: ${errText}` })}\n\n`,
      {
        status: 200,
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
        },
      }
    );
  }

  const reader = modalRes.body.getReader();

  const stream = new ReadableStream({
    async pull(controller) {
      try {
        const { value, done } = await reader.read();
        if (done) {
          controller.close();
          return;
        }
        if (value) {
          controller.enqueue(value);
        }
      } catch (err) {
        const msg =
          err instanceof Error
            ? err.message
            : 'Modal /v1/agent/respond-stream closed unexpectedly';
        const encoder = new TextEncoder();
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              type: 'error',
              message: `Modal pipeline stream terminated: ${msg}`,
            })}\n\n`
          )
        );
        controller.close();
      }
    },
    cancel() {
      reader.cancel().catch(() => {});
    },
  });

  return new Response(stream, {
    headers: {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    },
  });
}
