import { authenticateAi } from '@/lib/ai/store.server';
import { aiConfiguration } from '@/lib/ai/client';
import { aiHeaders, aiErrorResponse } from '@/lib/ai/http';
import { safeAiError } from '@/lib/ai/contracts';
export async function GET(request: Request) {
  try {
    const store = await authenticateAi(request);
    let enabled = true;
    let reason = '';
    try {
      aiConfiguration();
    } catch (error) {
      enabled = false;
      reason = safeAiError(error).message;
    }
    if (!enabled)
      return Response.json(
        {
          organisers: store.identity.organisers,
          conversations: [],
          enabled,
          reason,
        },
        { headers: aiHeaders },
      );
    return Response.json(
      {
        organisers: store.identity.organisers,
        conversations: await store.conversations(),
        enabled,
      },
      { headers: aiHeaders },
    );
  } catch (error) {
    return aiErrorResponse(error);
  }
}
