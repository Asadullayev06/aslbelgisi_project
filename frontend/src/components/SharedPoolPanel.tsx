import { useEffect, useState } from "react";
import { api } from "@/api";
import type { SharedPoolSummary } from "@/types";

export function SharedPoolPanel({ projectId }: { projectId: number }) {
  const [data, setData] = useState<SharedPoolSummary | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  async function load() {
    setBusy(true); setError("");
    try { setData(await api.sharedPool(projectId)); }
    catch (e: any) { setError(e.message); }
    finally { setBusy(false); }
  }
  useEffect(() => { void load(); }, [projectId]);
  return <section className="rounded-xl border border-accent/30 bg-surface p-4 space-y-3">
    <div className="flex items-center justify-between gap-3"><h3 className="font-bold">Loyiha umumiy kodlari — barcha seriyalar</h3><button disabled={busy} onClick={load} className="text-accent disabled:opacity-50">{busy ? "Yuklanmoqda…" : "Yangilash"}</button></div>
    {error && <p role="alert" className="text-danger">{error}</p>}
    {data && <><div className="grid gap-3 sm:grid-cols-2">{(["km", "sscc"] as const).map(kind => <div key={kind} className="rounded-lg bg-surface2 p-3">
      <b>{kind.toUpperCase()}</b><p>Jami: {data[kind].total} · Ishlatilgan: {data[kind].used} · Qolgan: {data[kind].remaining}</p>
      {data[kind].remaining > 0 && <><a className="text-accent underline" href={`/api/projects/${projectId}/shared-pool/remaining?kind=${kind}`}>Qolgan kodlarni TXT yuklash</a>
      <details className="mt-2"><summary>Birinchi 20 kod</summary><pre className="text-xs overflow-auto">{data[kind].preview.join("\n")}</pre></details></>}
    </div>)}</div><p className="text-sm">Ochiq qutilardagi KM: {data.claimed_km}</p>
    <p role="status" className={data.all_used ? "text-success font-bold" : "text-warning"}>{data.all_used ? "Barcha KM va SSCC kodlar qutilarda ishlatilgan. Umumiy ro'yxat to'liq." : "Loyiha hali to'liq emas: umumiy ro'yxatda ishlatilmagan yoki ochiq qutidagi kodlar bor."}</p>
    <p className="text-xs text-muted">Seriya o'z rejasini mustaqil yakunlaydi. Bu hisob barcha seriyalar bo'yicha; ASLga yuborish holati har bir seriyada alohida.</p></>}
  </section>;
}
