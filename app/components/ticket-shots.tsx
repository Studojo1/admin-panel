// TICKET-SHOTS (3 Dec 2026): screenshot thumbnails on a ticket. Each is fetched with the admin's token (the route is
// admin only, the blobs are private) into an object URL; clicking opens it full size in a new tab.
import { useEffect, useState } from "react";
import { getToken } from "~/lib/api";
import type { ShotView } from "~/lib/ticket-shots";

function Thumb({ shot }: { shot: ShotView }) {
  const [src, setSrc] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let url: string | null = null;
    let gone = false;
    (async () => {
      try {
        const token = await getToken();
        const res = await fetch(shot.url, { headers: token ? { Authorization: `Bearer ${token}` } : {}, credentials: "include" });
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        url = URL.createObjectURL(await res.blob());
        if (!gone) setSrc(url);
      } catch {
        if (!gone) setFailed(true);
      }
    })();
    return () => {
      gone = true;
      if (url) URL.revokeObjectURL(url);
    };
  }, [shot.url]);

  if (failed) return <div className="flex h-24 w-full items-center justify-center rounded-lg border-2 border-neutral-300 bg-neutral-100 text-[11px] text-neutral-500">Could not load</div>;
  if (!src) return <div className="h-24 w-full animate-pulse rounded-lg border-2 border-neutral-300 bg-neutral-100" />;
  return (
    <a
      href={src}
      target="_blank"
      rel="noopener noreferrer"
      className="block overflow-hidden rounded-lg border-2 border-neutral-300 bg-neutral-100 transition-colors hover:border-neutral-900"
      title={`${shot.filename}, ${shot.source === "whatsapp" ? "sent on WhatsApp" : "added in Stu"}`}
    >
      <img src={src} alt={shot.filename} className="block h-24 w-full object-cover" />
    </a>
  );
}

export function ShotGrid({ shots }: { shots: ShotView[] }) {
  if (!shots.length) return null;
  return (
    <div className="grid grid-cols-3 gap-2 sm:grid-cols-6">
      {shots.map((s) => (
        <Thumb key={s.id} shot={s} />
      ))}
    </div>
  );
}
