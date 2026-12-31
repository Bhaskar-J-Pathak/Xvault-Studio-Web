"use client";

import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { CHARACTER_CHAT_ENABLED } from "@/lib/character-chat-feature";

interface UnreadCharacterMessage { id: string; projectId: string; characterId: string }
interface Inbox {
  unread: UnreadCharacterMessage[];
  refresh: () => Promise<void>;
  setConversationOpen: (open: boolean) => void;
}
const InboxContext = createContext<Inbox>({ unread: [], refresh: async () => {}, setConversationOpen: () => {} });
export const useCharacterInbox = () => useContext(InboxContext);

export function CharacterInboxProvider({ projectId, children }: { projectId: string; children: React.ReactNode }) {
  const [unread, setUnread] = useState<UnreadCharacterMessage[]>([]);
  const conversationOpen = useRef(false);
  const lastActivity = useRef(0);
  const lastAttempt = useRef(0);
  const generating = useRef(false);
  const refresh = useCallback(async () => {
    if (!CHARACTER_CHAT_ENABLED) return;
    try {
      const response = await fetch(`/api/studio/characters/inbox?projectId=${projectId}`, { cache: "no-store" });
      if (!response.ok) return;
      const body = await response.json();
      if (Array.isArray(body.unread)) setUnread(body.unread);
    } catch { /* Background availability never interrupts writing. */ }
  }, [projectId]);
  const setConversationOpen = useCallback((open: boolean) => { conversationOpen.current = open; }, []);

  useEffect(() => {
    if (!CHARACTER_CHAT_ENABLED) return;
    let disposed = false;
    lastAttempt.current = 0;
    lastActivity.current = Date.now();
    const active = () => document.visibilityState === "visible";
    const recordActivity = () => { lastActivity.current = Date.now(); };
    const check = async () => {
      if (!active() || disposed) return;
      await refresh();
      if (disposed || !active() || conversationOpen.current || generating.current || Date.now() - lastActivity.current < 30000 || Date.now() - lastAttempt.current < 300000) return;
      generating.current = true;
      lastAttempt.current = Date.now();
      try {
        // Only a visible, quiet app session can request an opening. Server-side
        // entitlement, history, cooldown and account lease checks are decisive.
        const response = await fetch("/api/studio/characters/outreach", {
          method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }),
        });
        if (response.ok && !disposed) await refresh();
      } catch { /* Silence is fine; never show a synthetic character error. */ }
      finally { generating.current = false; }
    };
    const onVisible = () => { if (active()) { recordActivity(); void refresh(); } };
    const initial = setTimeout(() => { void refresh(); }, 0);
    const timer = setInterval(() => { void check(); }, 30000);
    document.addEventListener("visibilitychange", onVisible);
    document.addEventListener("keydown", recordActivity, { passive: true });
    document.addEventListener("pointerdown", recordActivity, { passive: true });
    return () => {
      disposed = true;
      clearTimeout(initial);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
      document.removeEventListener("keydown", recordActivity);
      document.removeEventListener("pointerdown", recordActivity);
    };
  }, [projectId, refresh]);

  const value = useMemo(() => ({ unread, refresh, setConversationOpen }), [unread, refresh, setConversationOpen]);
  return <InboxContext.Provider value={value}>{children}</InboxContext.Provider>;
}
