import { useEffect, useState } from "react";
import { Upload, Download, Plus, ArrowLeft } from "lucide-react";
import { api } from "@/api";
import { Button } from "@/components/ui/Button";
import { Card, CardHead } from "@/components/ui/Card";
import { Input } from "@/components/ui/Input";

type Project = { id: number; product_name: string; act_filename: string; series: { id: number; series: string; code_count: number }[] };

export function Certification({ onExit }: { onExit: () => void }) {
  const [projects, setProjects] = useState<Project[]>([]);
  const [product, setProduct] = useState("");
  const [series, setSeries] = useState("");
  const [codes, setCodes] = useState("");
  const [selected, setSelected] = useState<number | null>(null);
  const [message, setMessage] = useState("");
  const load = () => api.certificationList().then(setProjects).catch(e => setMessage(e.message));
  useEffect(() => { load(); }, []);

  async function create() {
    if (!product.trim()) return;
    await api.certificationCreate(product.trim());
    setProduct(""); setMessage("Loyiha yaratildi"); load();
  }
  async function addSeries() {
    if (!selected || !series.trim()) return;
    const r = await api.certificationAddSeries(selected, series.trim(), codes);
    setSeries(""); setCodes(""); setMessage(`${r.accepted} ta kod qo'shildi, ${r.duplicates} ta takroriy`); load();
  }
  async function uploadAct(file?: File) {
    if (!selected || !file) return;
    await api.certificationUploadAct(selected, file); setMessage("Akt saqlandi"); load();
  }
  async function uploadCodes(seriesId: number, file?: File) {
    if (!file) return;
    const r = await api.certificationUploadCodes(seriesId, file);
    setMessage(`${r.accepted} ta kod qo'shildi, ${r.duplicates} ta takroriy`); load();
  }
  async function download(seriesId: number) {
    const blob = await api.certificationExport(seriesId);
    const a = document.createElement("a"); a.href = URL.createObjectURL(blob); a.download = "MK-kodlar.xlsx"; a.click(); URL.revokeObjectURL(a.href);
  }

  return <div className="mx-auto max-w-6xl px-6 py-10">
    <button onClick={onExit} className="text-muted hover:text-text inline-flex items-center gap-1 mb-4"><ArrowLeft className="size-4" /> Ortga</button>
    <div className="mb-6"><div className="text-3xl font-extrabold tracking-tight text-accent">Sertifikat / Akt</div><div className="text-muted text-sm mt-1">Laboratoriyaga topshirilgan mahsulot va unga tegishli KM kodlarni saqlash</div></div>
    {message && <div className="mb-4 rounded-lg border border-accent/30 bg-accent/10 p-3 text-sm">{message}</div>}
    <div className="grid gap-5 lg:grid-cols-[320px_1fr]">
      <Card><CardHead title="Yangi loyiha" /><div className="space-y-3"><Input placeholder="Mahsulot nomi" value={product} onChange={e => setProduct(e.target.value)} /><Button onClick={create} disabled={!product.trim()}><Plus className="size-4" /> Loyiha ochish</Button></div></Card>
      <Card><CardHead title="Mahsulotlar" /><div className="space-y-2">{projects.map(p => <button key={p.id} onClick={() => setSelected(p.id)} className={`w-full rounded-lg border p-3 text-left ${selected === p.id ? "border-accent bg-accent/10" : "border-border"}`}><div className="font-semibold">{p.product_name}</div><div className="text-xs text-muted">{p.series.length} seriya · {p.act_filename || "Akt yuklanmagan"}</div></button>)}{projects.length === 0 && <div className="text-muted text-sm">Hali loyiha yo'q.</div>}</div></Card>
    </div>
    {selected && <Card className="mt-5"><CardHead title="Tanlangan loyiha" right={<label className="inline-flex cursor-pointer items-center gap-2 text-sm text-accent"><Upload className="size-4" /> Akt yuklash<input type="file" className="hidden" onChange={e => uploadAct(e.target.files?.[0])} /></label>} /><div className="grid gap-3 md:grid-cols-[180px_1fr_auto] mb-5"><Input placeholder="Seriya" value={series} onChange={e => setSeries(e.target.value)} /><textarea className="min-h-24 rounded-lg border border-border bg-surface2 p-3 text-sm" placeholder="KM kodlarni shu yerga joylang" value={codes} onChange={e => setCodes(e.target.value)} /><Button onClick={addSeries} disabled={!series.trim()}><Plus className="size-4" /> Seriya</Button></div><div className="space-y-2">{projects.find(p => p.id === selected)?.series.map(s => <div key={s.id} className="flex items-center justify-between gap-3 rounded-lg border border-border p-3"><div><div className="font-semibold">{s.series}</div><div className="text-xs text-muted">{s.code_count} ta KM kod</div></div><div className="flex gap-2"><label className="cursor-pointer rounded-lg border border-border px-3 py-2 text-sm"><Upload className="inline size-4" /> Excel<input type="file" accept=".xlsx,.xls,.csv,.tsv,.txt" className="hidden" onChange={e => uploadCodes(s.id, e.target.files?.[0])} /></label><Button variant="outline" size="sm" onClick={() => download(s.id)}><Download className="size-4" /></Button></div></div>)}</div></Card>}
  </div>;
}
