import CharacterConversations from "@/components/character-conversations";
import { redirect } from "next/navigation";
import { CHARACTER_CHAT_ENABLED } from "@/lib/character-chat-feature";

export default async function CharactersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  if (!CHARACTER_CHAT_ENABLED) redirect(`/studio/${projectId}`);
  return <CharacterConversations projectId={projectId} />;
}
