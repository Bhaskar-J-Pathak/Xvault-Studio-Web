/** Serialize autosaves and explicit chat-triggered saves through the same queue. */
export function createOrderedEditorSave<T>(initialContent: T, write: (content: T, wordCount: number) => Promise<void>) {
  let saved = JSON.stringify(initialContent);
  let tail: Promise<void> = Promise.resolve();
  return {
    save(content: T, wordCount: number): Promise<void> {
      const serialized = JSON.stringify(content);
      const pending = tail.catch(() => {}).then(async () => {
        if (serialized === saved) return;
        await write(content, wordCount);
        saved = serialized;
      });
      tail = pending;
      return pending;
    },
    isSaved(content: T): boolean { return JSON.stringify(content) === saved; },
  };
}
