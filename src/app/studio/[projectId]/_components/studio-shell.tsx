"use client";

import { useEffect, useState } from "react";
import StudioSidebar from "./studio-sidebar";
import StudioRetentionPrompts from "./studio-retention-prompts";
import { CharacterInboxProvider, useCharacterInbox } from "@/components/character-inbox";
import Link from "next/link";
import { PanelLeftOpen } from "lucide-react";
import { CHARACTER_CHAT_ENABLED } from "@/lib/character-chat-feature";

interface Chapter {
  id: string;
  title: string;
  word_count: number;
  position: number;
}

interface Props {
  projectId: string;
  projectTitle: string;
  initialChapters: Chapter[];
  children: React.ReactNode;
}

export default function StudioShell({
  ...props
}: Props) {
  return <CharacterInboxProvider projectId={props.projectId}><StudioShellContent {...props} /></CharacterInboxProvider>;
}

function StudioShellContent({
  projectId,
  projectTitle,
  initialChapters,
  children,
}: Props) {
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      try { setSidebarCollapsed(localStorage.getItem("xv_studio_sidebar_collapsed") === "true"); } catch { /* Storage is optional. */ }
    });
    return () => cancelAnimationFrame(frame);
  }, []);
  const toggleSidebar = () => {
    setSidebarCollapsed(previous => {
      const next = !previous;
      try { localStorage.setItem("xv_studio_sidebar_collapsed", String(next)); } catch { /* Storage is optional. */ }
      return next;
    });
  };
  const { unread } = useCharacterInbox();
  const firstUnread = unread[0];

  // A save only nudges the durable queue after a quiet period. The database
  // scheduler remains responsible if the tab closes before this timer fires.
  useEffect(() => {
    if (!CHARACTER_CHAT_ENABLED) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const saved = (event: Event) => {
      const detail = (event as CustomEvent<{ projectId: string }>).detail;
      if (detail?.projectId !== projectId) return;
      clearTimeout(timer);
      timer = setTimeout(() => {
        void fetch(`/api/studio/characters/sync`, {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ projectId }),
        }).catch(() => {});
      }, 12000);
    };
    window.addEventListener("xv-chapter-saved", saved);
    return () => { clearTimeout(timer); window.removeEventListener("xv-chapter-saved", saved); };
  }, [projectId]);

  // Keep the selected editor theme active on World Board, Story Pulse and
  // other studio routes that do not mount the chapter editor itself.
  useEffect(() => {
    try {
      const stored = localStorage.getItem("xv_editor_prefs");
      const parsed = stored ? JSON.parse(stored) as { theme?: string } : null;
      const theme = parsed?.theme;
      document.documentElement.setAttribute(
        "data-editor-theme",
        theme === "light" || theme === "dark" || theme === "sepia" ? theme : "sepia"
      );
    } catch {
      document.documentElement.setAttribute("data-editor-theme", "sepia");
    }
  }, []);

  useEffect(() => {
    window.dispatchEvent(new CustomEvent("xv-sidebar-change", { detail: { open: sidebarOpen } }));
  }, [sidebarOpen]);

  useEffect(() => {
    const updateForTour = (event: Event) => {
      const requested = (event as CustomEvent<{ open?: boolean }>).detail?.open;
      if (typeof requested === "boolean") setSidebarOpen(requested);
    };
    window.addEventListener("xv-tour-sidebar-request", updateForTour);
    return () => window.removeEventListener("xv-tour-sidebar-request", updateForTour);
  }, []);

  return (
    <div data-private className="studio-shell-bg flex h-[100dvh] overflow-hidden bg-white">
      {/* Mobile backdrop */}
      {sidebarOpen && (
        <div
          className="fixed inset-0 z-40 bg-black/50 md:hidden"
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <StudioSidebar
        projectId={projectId}
        projectTitle={projectTitle}
        initialChapters={initialChapters}
        isMobileOpen={sidebarOpen}
        onMobileClose={() => setSidebarOpen(false)}
        collapsed={sidebarCollapsed}
        onCollapse={toggleSidebar}
      />
      {sidebarCollapsed && <div className="studio-mobile-bar hidden md:flex w-12 shrink-0 flex-col items-center border-r border-black/[0.06] bg-[#F7F6F4] pt-3">
        <button onClick={toggleSidebar} aria-label="Expand left sidebar" aria-expanded={false} aria-controls="studio-sidebar" title="Expand left sidebar" className="flex h-10 w-10 items-center justify-center rounded-lg text-[#1A1A1A]/60 hover:bg-black/[0.05]">
          <PanelLeftOpen size={18} />
        </button>
      </div>}

      <div className="flex-1 flex flex-col overflow-hidden min-w-0">
        {/* Mobile top bar */}
        <div className="studio-mobile-bar md:hidden flex items-center gap-3 px-4 h-12 shrink-0 border-b border-black/[0.06] bg-[#F7F6F4]">
          <button
            data-tour="mobile-menu"
            onClick={() => setSidebarOpen(true)}
            className="-ml-2 flex h-11 w-11 items-center justify-center rounded-lg text-[#1A1A1A]/50 transition-colors hover:bg-black/[0.05]"
            aria-label="Open chapters"
          >
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <line x1="3" y1="6" x2="21" y2="6" />
              <line x1="3" y1="12" x2="15" y2="12" />
              <line x1="3" y1="18" x2="18" y2="18" />
            </svg>
          </button>
          <span className="text-[13px] font-semibold text-[#1A1A1A] truncate tracking-tight">
            {projectTitle}
          </span>
          {CHARACTER_CHAT_ENABLED && firstUnread && <Link href={`/studio/${firstUnread.projectId}/characters/${firstUnread.characterId}`} className="ml-auto shrink-0 rounded-full bg-violet-600 px-2.5 py-1 text-[11px] text-white" aria-label={`${unread.length} unread character messages`}>Messages · {unread.length}</Link>}
        </div>

        <main className="flex-1 overflow-hidden">{children}</main>
      </div>
      <StudioRetentionPrompts projectId={projectId} />
    </div>
  );
}
