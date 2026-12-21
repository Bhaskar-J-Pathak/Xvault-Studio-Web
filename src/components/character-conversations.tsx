"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowLeft, ArrowUp, Check, ChevronDown, Flag, Loader2, MessageCircle, RefreshCw, X } from "lucide-react";
import type { CharacterAccess, CharacterTurn } from "@/lib/character-chat";
import { formatCharacterDialogue } from "@/lib/character-chat";
import { characterConnectionMessage, readCharacterResponse as readResponse, sendCharacterMessage } from "@/lib/character-chat-transport";
import { useCharacterInbox } from "./character-inbox";
import { usePostHog } from "posthog-js/react";
import "./character-conversations.css";

interface Character { id: string; name: string }
interface Props {
  projectId: string;
  initialCharacterId?: string;
  compact?: boolean;
  onClose?: () => void;
  beforeSend?: () => Promise<void>;
  active?: boolean;
}

export default function CharacterConversations({ projectId, initialCharacterId, compact = false, onClose, beforeSend, active = true }: Props) {
  const ph = usePostHog();
  const { unread, refresh: refreshInbox, setConversationOpen } = useCharacterInbox();
  const [characters, setCharacters] = useState<Character[]>([]);
  const [selectedId, setSelectedId] = useState(initialCharacterId ?? "");
  const [access, setAccess] = useState<CharacterAccess | null>(null);
  const [turns, setTurns] = useState<CharacterTurn[]>([]);
  const [loading, setLoading] = useState(true);
  const [historyLoading, setHistoryLoading] = useState(true);
  const [hasMore, setHasMore] = useState(false);
  const [draft, setDraft] = useState("");
  const [pendingPhase, setPendingPhase] = useState<"sending" | "memory" | "reply">("sending");
  const [pending, setPending] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [reportId, setReportId] = useState<string | null>(null);
  const [reportBusy, setReportBusy] = useState(false);
  const [reload, setReload] = useState(0);
  const [outreachEnabled, setOutreachEnabled] = useState(true);
  const [preferenceBusy, setPreferenceBusy] = useState(false);
  const busyRef = useRef(false);
  const retryRef = useRef<{ characterId: string; message: string; id: string } | null>(null);
  const endRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const selected = characters.find((character) => character.id === selectedId);
  const exhausted = Boolean(access && !access.paid && access.remaining === 0);

  useEffect(() => {
    if (!active) return;
    setConversationOpen(true);
    return () => setConversationOpen(false);
  }, [active, setConversationOpen]);

  useEffect(() => {
    if (!active) return;
    const controller = new AbortController();
    fetch(`/api/studio/characters?projectId=${projectId}`, { signal: controller.signal })
      .then(readResponse).then((data) => {
        setCharacters(data.characters);
        if (!data.characters.length) setHistoryLoading(false);
        setAccess(data.access);
        setSelectedId((current) => data.characters.some((character: Character) => character.id === current) ? current : data.characters[0]?.id ?? "");
      }).catch((err) => { if (!controller.signal.aborted) { setError(characterConnectionMessage(err)); setHistoryLoading(false); } })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [projectId, reload, active]);

  useEffect(() => {
    if (!selectedId || !active) return;
    const controller = new AbortController();
    let ownsResume = false;
    fetch(`/api/studio/characters/${selectedId}?projectId=${projectId}`, { signal: controller.signal })
      .then(readResponse).then(async (data) => {
        if (controller.signal.aborted) return;
        setTurns(data.turns); setHasMore(data.hasMore); setOutreachEnabled(data.outreachEnabled !== false);
        // Preparation is durable and can continue with this view closed.
        void fetch(`/api/studio/characters/${selectedId}/prepare`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId }) }).catch(() => {});
        if (data.pending && !busyRef.current) {
          const saved = data.pending;
          ownsResume = true; busyRef.current = true; setPending(saved.message); setPendingPhase("memory");
          retryRef.current = { characterId: selectedId, message: saved.message, id: saved.id };
          try {
            const resumed = await sendCharacterMessage(`/api/studio/characters/${selectedId}/chat`, { projectId, requestId: saved.id, message: saved.message }, { resume: true, signal: controller.signal, onProgress: phase => { if (!controller.signal.aborted) setPendingPhase(phase); } });
            if (controller.signal.aborted) return;
            setTurns(current => current.some(turn => turn.id === resumed.turn.id) ? current : [...current, resumed.turn]);
            if (resumed.access) setAccess(resumed.access);
            retryRef.current = null;
          } catch (err) {
            if (!controller.signal.aborted) { setError(characterConnectionMessage(err)); setDraft(saved.message); }
          } finally {
            if (!controller.signal.aborted) { busyRef.current = false; setPending(null); }
          }
        }
      })
      .catch((err) => { if (!controller.signal.aborted) setError(characterConnectionMessage(err)); })
      .finally(() => { if (!controller.signal.aborted) setHistoryLoading(false); });
    return () => { controller.abort(); if (ownsResume) { busyRef.current = false; setPending(null); } };
  }, [projectId, selectedId, reload, active]);

  const missingUnreadIds = unread.filter((item) => item.projectId === projectId && item.characterId === selectedId && !turns.some((turn) => turn.id === item.id)).map((item) => item.id).join(",");
  useEffect(() => {
    if (!active || !selectedId || !missingUnreadIds || historyLoading || pending) return;
    const controller = new AbortController();
    fetch(`/api/studio/characters/${selectedId}?projectId=${projectId}`, { signal: controller.signal })
      .then(readResponse).then((data) => {
        setTurns((current) => [...new Map<string, CharacterTurn>([...current, ...data.turns].map((turn) => [turn.id, turn])).values()].sort((a, b) => a.created_at.localeCompare(b.created_at)));
      }).catch(() => { /* A later inbox refresh can retry without clearing the draft. */ });
    return () => controller.abort();
  }, [active, projectId, selectedId, missingUnreadIds, historyLoading, pending]);

  const unreadLoadedIds = turns.filter((turn) => turn.initiated_by_character && !turn.read_at).map((turn) => turn.id).slice(-40).join(",");
  useEffect(() => {
    if (!active || !selectedId || historyLoading || !unreadLoadedIds) return;
    let disposed = false;
    let marking = false;
    const markRead = async () => {
      if (marking || document.visibilityState !== "visible") return;
      marking = true;
      const ids = unreadLoadedIds.split(",");
      try {
        await readResponse(await fetch(`/api/studio/characters/${selectedId}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, turnIds: ids }) }));
        if (!disposed) {
          setTurns((current) => current.map((turn) => ids.includes(turn.id) ? { ...turn, read_at: new Date().toISOString() } : turn));
          void refreshInbox();
        }
      } catch { marking = false; }
    };
    void markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => { disposed = true; document.removeEventListener("visibilitychange", markRead); };
  }, [active, projectId, selectedId, historyLoading, unreadLoadedIds, refreshInbox]);

  const latestTurnId = turns[turns.length - 1]?.id;
  useEffect(() => { endRef.current?.scrollIntoView({ behavior: "smooth", block: "end" }); }, [latestTurnId, pending]);

  const refreshAccess = useCallback(async () => {
    try {
      const data = await readResponse(await fetch(`/api/studio/characters?projectId=${projectId}`));
      setAccess(data.access);
    } catch { /* The saved reply remains usable if the allowance refresh fails. */ }
  }, [projectId]);

  function chooseCharacter(id: string) {
    if (busyRef.current || preferenceBusy || id === selectedId) return;
    setSelectedId(id);
    setTurns([]);
    setDraft("");
    setError("");
    setHasMore(false);
    setReportId(null);
    setHistoryLoading(true);
  }

  async function toggleOutreach() {
    if (!selectedId || preferenceBusy || pending) return;
    const next = !outreachEnabled;
    setPreferenceBusy(true);
    setOutreachEnabled(next);
    try {
      const data = await readResponse(await fetch(`/api/studio/characters/${selectedId}`, {
        method: "PATCH", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, outreachEnabled: next }),
      }));
      setOutreachEnabled(data.outreachEnabled);
    } catch (err) { setOutreachEnabled(!next); setError(err instanceof Error ? err.message : "Could not save preference."); }
    finally { setPreferenceBusy(false); }
  }

  async function send() {
    const message = draft.trim();
    if (!message || !selectedId || busyRef.current || exhausted || historyLoading) return;
    busyRef.current = true;
    setPendingPhase("sending");
    setPending(message);
    setDraft("");
    setError("");
    const previousAttempt = retryRef.current;
    const requestId = previousAttempt?.characterId === selectedId && previousAttempt.message === message ? previousAttempt.id : crypto.randomUUID();
    retryRef.current = { characterId: selectedId, message, id: requestId };
    const startedAt = performance.now();
    let stage = "client_prepare";
    try {
      await beforeSend?.();
      stage = "request";
      const data = await sendCharacterMessage(`/api/studio/characters/${selectedId}/chat`, { projectId, message, requestId }, { onProgress: setPendingPhase });
      if (data.turn?.id !== requestId || typeof data.turn.reply !== "string" || !data.turn.reply.trim() || data.turn.user_text !== message) {
        throw new Error("The reply did not arrive completely. Your message is still here; please try sending again.");
      }
      if (data.recovered) {
        try { ph?.capture("character_chat_recovered", { source: "browser", feature: "character_chat", request_id: requestId, elapsed_ms: Math.round(performance.now() - startedAt) }); }
        catch { /* Recovery must not depend on analytics availability. */ }
      }
      setTurns((current) => current.some((turn) => turn.id === data.turn.id) ? current : [...current, data.turn]);
      setDraft("");
      retryRef.current = null;
      if (data.access) setAccess(data.access);
      else void refreshAccess();
      inputRef.current?.focus();
    } catch (err) {
      const status = (err as { status?: unknown } | null)?.status;
      try {
        ph?.capture("character_chat_failed", {
          source: "browser", feature: "character_chat", stage, request_id: requestId,
          elapsed_ms: Math.round(performance.now() - startedAt),
          ...(typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}),
        });
      } catch { /* Analytics must not interfere with draft recovery. */ }
      setDraft(message);
      setError(characterConnectionMessage(err));
      if ((err as { code?: string }).code === "trial_exhausted") void refreshAccess();
    } finally {
      busyRef.current = false;
      setPending(null);
    }
  }

  async function olderMessages() {
    if (!turns[0] || historyLoading) return;
    setHistoryLoading(true);
    try {
      const data = await readResponse(await fetch(`/api/studio/characters/${selectedId}?projectId=${projectId}&before=${encodeURIComponent(turns[0].created_at)}`));
      setTurns((current) => [...data.turns, ...current]);
      setHasMore(data.hasMore);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not load history."); }
    finally { setHistoryLoading(false); }
  }

  async function report(reason: string) {
    if (!reportId || reportBusy) return;
    setReportBusy(true);
    try {
      await readResponse(await fetch(`/api/studio/characters/${selectedId}/report`, {
        method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ projectId, turnId: reportId, reason }),
      }));
      setTurns((current) => current.map((turn) => turn.id === reportId ? { ...turn, reported: true } : turn));
      setReportId(null);
    } catch (err) { setError(err instanceof Error ? err.message : "Could not save report."); }
    finally { setReportBusy(false); }
  }

  return (
    <div data-private className={`character-conversations flex h-full min-h-0 min-w-0 ${compact ? "character-compact" : ""}`}>
      {!compact && <aside className="character-border hidden w-56 shrink-0 flex-col border-r lg:flex" aria-label="Story characters">
        <div className="character-border border-b px-5 py-5">
          <h1 className="font-serif text-2xl tracking-tight">Characters</h1>
          <p className="character-muted mt-2 text-xs leading-5">The people in your pages.<br />A conversation of your own.</p>
        </div>
        <nav className="flex-1 space-y-1 overflow-y-auto p-3" aria-label="Choose a conversation">
          {characters.map((character) => <button type="button" key={character.id} disabled={Boolean(pending) || preferenceBusy}
            aria-current={selectedId === character.id ? "true" : undefined} onClick={() => chooseCharacter(character.id)}
            className={`flex w-full items-center gap-3 rounded-xl px-3 py-3 text-left transition-opacity hover:opacity-80 disabled:opacity-50 ${selectedId === character.id ? "character-inset" : ""}`}>
            <span className="character-avatar flex h-8 w-8 shrink-0 items-center justify-center rounded-xl font-serif">{character.name.charAt(0)}</span>
            <span className="truncate text-sm font-medium">{character.name}</span>
            {unread.some((item) => item.projectId === projectId && item.characterId === character.id) && <span className="ml-auto h-2 w-2 shrink-0 rounded-full bg-violet-500" aria-label="Unread message" />}
          </button>)}
        </nav>
        <Link href={`/studio/${projectId}/worldboard`} className="character-muted character-border border-t px-5 py-4 text-xs hover:underline">Open World Board</Link>
      </aside>}
      <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label="Character conversations">
      <header className="character-border flex shrink-0 items-center gap-3 border-b px-5 py-4">
        {onClose && <button type="button" onClick={onClose} className="character-icon md:hidden" aria-label="Back to manuscript"><ArrowLeft size={18} /></button>}
        <span className="character-avatar flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl font-serif text-xl" aria-hidden="true">{selected?.name.charAt(0) || <MessageCircle size={18} />}</span>
        <div className="min-w-0 flex-1">
          <p className="character-muted mb-0.5 text-[10px] font-semibold uppercase tracking-[0.18em]">Your characters</p>
          <div className="relative max-w-xs">
            <select aria-label="Choose a character" value={selectedId} disabled={Boolean(pending) || preferenceBusy || loading || !characters.length}
              onChange={(event) => chooseCharacter(event.target.value)} className="w-full appearance-none bg-transparent pr-7 text-sm font-semibold outline-none disabled:opacity-60">
              {!characters.length && <option value="">Characters</option>}
              {characters.map((character) => <option key={character.id} value={character.id}>{character.name}{unread.some((item) => item.projectId === projectId && item.characterId === character.id) ? " · New message" : ""}</option>)}
            </select>
            <ChevronDown size={13} className="pointer-events-none absolute right-1 top-1" />
          </div>
        </div>
        {onClose && <button type="button" onClick={onClose} className="character-icon hidden md:flex" aria-label="Close character conversations"><X size={17} /></button>}
      </header>

      {access && <div className="character-border character-muted flex shrink-0 items-center justify-between gap-2 border-b px-5 py-2 text-[11px]">
        <span>{access.paid ? "Included with your membership" : `${access.remaining} of ${access.trialLimit} introductory replies remaining`}</span>
        <span className="shrink-0">No writing credits</span>
      </div>}

      {!historyLoading && turns.some((turn) => turn.user_text !== null) && <label className="character-border character-muted flex shrink-0 items-center gap-2 border-b px-5 py-2 text-[11px]">
        <input type="checkbox" checked={outreachEnabled} disabled={preferenceBusy || Boolean(pending)} onChange={() => void toggleOutreach()} className="accent-violet-600" />
        Let {selected?.name} message first occasionally
      </label>}

      <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5" aria-busy={loading || historyLoading}>
        <div className={`${compact ? "" : "mx-auto max-w-2xl"} space-y-6`}>
          {loading ? <div role="status" className="character-muted flex items-center justify-center gap-2 py-16 text-sm"><Loader2 size={16} className="animate-spin" />Loading your characters…</div> :
            !characters.length && !error ? <div className="py-16 text-center">
              <MessageCircle size={28} className="character-muted mx-auto mb-4" />
              <h2 className="font-serif text-2xl">Someone to talk to.</h2>
              <p className="character-muted mx-auto mt-3 max-w-sm text-sm leading-6">Your story’s characters will appear here. Add a character on World Board, then bring them to life in your manuscript.</p>
              <Link href={`/studio/${projectId}/worldboard`} className="character-primary mt-5 inline-flex rounded-xl px-4 py-2.5 text-sm font-medium">Open World Board</Link>
            </div> : null}
          {hasMore && <button type="button" onClick={() => void olderMessages()} disabled={historyLoading || Boolean(pending)} className="character-muted mx-auto block text-xs underline underline-offset-4 disabled:opacity-40">{historyLoading ? "Loading…" : "Earlier conversations"}</button>}
          {!loading && selected && !turns.length && !historyLoading && !pending && <div className="py-16 text-center">
            <h2 className="font-serif text-3xl tracking-tight">{selected.name}</h2>
            <p className="character-muted mx-auto mt-3 max-w-xs text-sm leading-6">Their life is in your pages.<br />Your conversation starts here.</p>
          </div>}
          {!loading && selected && historyLoading && !turns.length && <div role="status" className="character-muted flex justify-center py-10"><Loader2 size={18} className="animate-spin" /><span className="sr-only">Loading conversation</span></div>}
          {turns.map((turn) => <article key={turn.id} className="space-y-5">
            {turn.user_text !== null && <div className="flex justify-end"><div className="character-author max-w-[90%] whitespace-pre-wrap break-words rounded-2xl rounded-tr-sm px-4 py-3 text-sm leading-6">{turn.user_text}</div></div>}
            <div className="group">
              <p className="character-muted mb-1 text-[11px] font-semibold">{selected?.name}</p>
              <p className="whitespace-pre-wrap break-words text-[15px] leading-7">{formatCharacterDialogue(turn.reply)}</p>
              {turn.reported ? <p className="character-muted mt-2 flex items-center gap-1 text-[10px]"><Check size={11} />Flagged · excluded from conversation memory</p> :
                <button type="button" disabled={Boolean(pending)} onClick={() => setReportId(reportId === turn.id ? null : turn.id)} aria-label="Report a problem with this reply" className="character-muted mt-2 flex items-center gap-1 rounded py-1 text-[10px] opacity-60 hover:opacity-100 focus:opacity-100 disabled:opacity-30"><Flag size={10} />Something feels wrong</button>}
              {reportId === turn.id && <div className="character-inset mt-2 rounded-xl p-3">
                <p className="mb-2 text-xs font-medium">What feels wrong?</p>
                <div className="flex flex-wrap gap-2">{[
                  ["knowledge", "Knows too much"], ["memory", "Invented a memory"], ["personality", "Out of character"], ["revision", "Missed a story change"],
                ].map(([reason, label]) => <button type="button" key={reason} disabled={reportBusy} onClick={() => void report(reason)} className="character-border rounded-lg border px-2.5 py-1.5 text-xs hover:opacity-70 disabled:opacity-40">{label}</button>)}</div>
                <p className="character-muted mt-2 text-[10px] leading-4">This exchange will be excluded from memory and their story knowledge will be checked again.</p>
              </div>}
            </div>
          </article>)}
          {pending && <div className="space-y-5">
            <div className="flex justify-end"><div className="character-author max-w-[90%] whitespace-pre-wrap break-words rounded-2xl px-4 py-3 text-sm leading-6">{pending}</div></div>
            <div role="status" className={pendingPhase === "reply" ? "character-typing" : "character-muted text-xs"}>
              {pendingPhase === "reply" ? <><span className="sr-only">{selected?.name ?? "Your character"} is typing</span>
              <span aria-hidden="true" className="character-typing-dots"><span /><span /><span /></span></> : <span>{pendingPhase === "sending" ? "Sending your message…" : "Syncing your latest writing… Your message is saved."}</span>}
            </div>
          </div>}
          <div ref={endRef} />
        </div>
      </div>

      <footer className="character-border shrink-0 border-t px-4 py-3">
        <div className={compact ? "" : "mx-auto max-w-2xl"}>
          {error && <div role="alert" className="mb-3 flex items-start gap-2 rounded-xl border border-red-400/30 bg-red-400/5 p-3 text-xs leading-5">
            <p className="flex-1">{error}</p>
            {!pending && <button type="button" onClick={() => { setError(""); setLoading(true); setHistoryLoading(true); setTurns([]); setReload((value) => value + 1); }} aria-label="Reload conversations" className="p-1"><RefreshCw size={13} /></button>}
          </div>}
          {exhausted ? <div className="character-inset rounded-xl p-4">
            <p className="text-sm font-medium">Keep the conversation going.</p>
            <p className="character-muted mt-1 text-xs leading-5">Character conversations are included with a subscription. Your history stays here.</p>
            <Link href="/pricing" className="character-primary mt-3 inline-flex rounded-lg px-3 py-2 text-xs font-medium">View membership</Link>
          </div> : <form onSubmit={(event) => { event.preventDefault(); void send(); }} className="character-inset character-border flex items-end gap-2 rounded-2xl border p-2">
            <textarea ref={inputRef} value={draft} onChange={(event) => setDraft(event.target.value)} maxLength={4000} rows={2}
              aria-label={selected ? `Message ${selected.name}` : "Message a character"} placeholder={selected ? `Message ${selected.name}…` : "Choose a character…"}
              disabled={!selected || Boolean(pending) || historyLoading}
              onKeyDown={(event) => { if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send(); } }}
              className="max-h-40 min-h-12 flex-1 resize-y bg-transparent px-2 py-1 text-sm leading-6 outline-none disabled:opacity-50" />
            <button type="submit" disabled={!selected || !draft.trim() || Boolean(pending) || historyLoading} aria-label="Send message" className="character-primary flex h-9 w-9 shrink-0 items-center justify-center rounded-xl disabled:opacity-30"><ArrowUp size={18} /></button>
          </form>}
          <p className="character-muted mt-2 text-center text-[10px] leading-4">Conversations stay outside your manuscript.{draft.length > 3500 ? ` ${draft.length}/4,000` : ""}</p>
        </div>
      </footer>
    </section>
    </div>
  );
}
