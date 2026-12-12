/** Lets screens tell the Library that a Drive file was deleted, so it drops it from the list. */
type Listener = (driveFileId: string) => void;

const listeners = new Set<Listener>();

export function onFileDeleted(listener: Listener) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function notifyFileDeleted(driveFileId: string) {
  listeners.forEach((l) => l(driveFileId));
}

/** The name a shared or downloaded copy gets: the scan's name with a matching extension. */
export function shareFileName(name: string, mimeType: string) {
  const ext = mimeType === 'application/pdf' ? '.pdf' : '.jpg';
  const clean = name.replace(/[\\/:*?"<>|]+/g, '_').trim() || 'Scan';
  return /\.(pdf|jpe?g)$/i.test(clean) ? clean : clean + ext;
}
