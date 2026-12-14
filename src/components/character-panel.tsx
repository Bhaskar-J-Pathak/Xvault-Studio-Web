"use client";

import { useRef, useState } from "react";
import CharacterConversations from "./character-conversations";
import "./character-conversations.css";

export default function CharacterPanel({ projectId, onClose, beforeSend, active = true }: {
  projectId: string; onClose: () => void; beforeSend: () => Promise<void>; active?: boolean;
}) {
  const [width, setWidth] = useState(390);
  const dragRef = useRef<{ x: number; width: number } | null>(null);
  return <aside className="character-panel-shell relative h-full shrink-0 border-l" style={{ "--character-panel-width": `${width}px` } as React.CSSProperties} aria-label="Character conversation panel">
    <div role="separator" aria-label="Resize character panel" aria-orientation="vertical" tabIndex={0}
      aria-valuemin={320} aria-valuemax={620} aria-valuenow={width}
      className="absolute inset-y-0 -left-1 z-10 hidden w-2 cursor-col-resize touch-none md:block"
      onPointerDown={(event) => { event.currentTarget.setPointerCapture(event.pointerId); dragRef.current = { x: event.clientX, width }; }}
      onPointerMove={(event) => { if (dragRef.current) setWidth(Math.max(320, Math.min(620, window.innerWidth - 360, dragRef.current.width + dragRef.current.x - event.clientX))); }}
      onPointerUp={() => { dragRef.current = null; }} onPointerCancel={() => { dragRef.current = null; }}
      onKeyDown={(event) => { if (event.key === "ArrowLeft" || event.key === "ArrowRight") { event.preventDefault(); setWidth((value) => Math.max(320, Math.min(620, value + (event.key === "ArrowLeft" ? 20 : -20)))); } }} />
    <CharacterConversations projectId={projectId} compact onClose={onClose} beforeSend={beforeSend} active={active} />
  </aside>;
}
