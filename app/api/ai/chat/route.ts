import { aiConfiguration } from '@/lib/ai/client';
import { authenticateAi } from '@/lib/ai/store.server';
import { createAiChatHandler } from '@/lib/ai/http';
import { groqResponsesProvider } from '@/lib/ai/provider.server';
import { organiserTools } from '@/lib/ai/organiser-tools';
import { readOrganiserAiData } from '@/lib/ai/organiser-tools.server';
export const maxDuration = 60;
export const POST = createAiChatHandler({
  authenticate: authenticateAi,
  configure: () => {
    aiConfiguration();
  },
  provider: groqResponsesProvider(),
  tools: organiserTools,
  read: readOrganiserAiData,
});
