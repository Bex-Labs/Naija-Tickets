import { authenticateAi } from '@/lib/ai/store.server';
import {
  aiHeaders,
  aiErrorResponse,
  conversationIdSchema,
} from '@/lib/ai/http';
import { AiError } from '@/lib/ai/contracts';
export async function GET(
  request: Request,
  context: { params: Promise<{ id: string }> },
) {
  try {
    const parsed = conversationIdSchema.safeParse((await context.params).id);
    if (!parsed.success)
      throw new AiError(404, 'NOT_FOUND', 'Conversation not found.');
    const store = await authenticateAi(request);
    return Response.json(
      {
        conversation: await store.conversation(parsed.data),
        messages: await store.history(parsed.data),
      },
      { headers: aiHeaders },
    );
  } catch (error) {
    return aiErrorResponse(error);
  }
}
