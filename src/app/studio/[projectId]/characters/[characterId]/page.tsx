import { notFound } from "next/navigation";
import { createServerSupabaseClient } from "@/lib/auth";
import CharacterConversations from "@/components/character-conversations";

export default async function CharacterPage({ params }: { params: Promise<{ projectId: string; characterId: string }> }) {
  const { projectId, characterId } = await params;
  const db = await createServerSupabaseClient();
  const { data } = await db.from("entities").select("id").eq("id", characterId).eq("project_id", projectId).eq("type", "character").maybeSingle();
  if (!data) notFound();
  return <CharacterConversations projectId={projectId} initialCharacterId={characterId} />;
}
