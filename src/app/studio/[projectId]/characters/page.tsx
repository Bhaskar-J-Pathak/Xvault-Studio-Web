import CharacterConversations from "@/components/character-conversations";

export default async function CharactersPage({ params }: { params: Promise<{ projectId: string }> }) {
  const { projectId } = await params;
  return <CharacterConversations projectId={projectId} />;
}
