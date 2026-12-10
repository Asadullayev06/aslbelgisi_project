import { useEffect, useMemo, useState, useRef } from "react";
import { ArrowLeft, Play, Upload, Sparkles, PackageOpen, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card, CardHead } from "@/components/ui/Card";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Toaster, useFlashes } from "@/components/ui/Toast";
import { api } from "@/api";
import type { ProjectSummary } from "@/types";

type SeriesPlan = { series: string; total_boxes: number; km_quantity: number; has_loose: boolean; loose_qty: number };

interface Props {
  onGroupCreated: () => void;
  onCreated: (projectId: number) => void;
  onCancel: () => void;
  /** When present, the admin came here via "Yangi seriya" from an existing
   *  product group — the name + product are locked to keep the new series
   *  in the same group. */
  presetName?: string;
  presetProduct?: string;
  /** When true, admin picks the (name, product) pair from a dropdown of
   *  existing loyihas instead of typing them. Rules out typos that would
   *  accidentally spawn a new product group. Ignored if preset* is set. */
  pickFromExisting?: boolean;
}

export function Setup({ onCreated, onGroupCreated, onCancel, presetName, presetProduct, pickFromExisting }: Props) {
  const [sharedMode, setSharedMode] = useState(false);
  const [seriesPlans, setSeriesPlans] = useState<SeriesPlan[]>([]);
  const [sharedKm, setSharedKm] = useState(10000);
  const isAdditional = !!(presetName || presetProduct);
  const [name, setName]                     = useState(presetName || "");
  const [productName, setProductName]       = useState(presetProduct || "");
  // Dropdown mode only: list of existing (name, product) pairs plus, per pair,
  // the series strings already in that group (for the duplicate warning).
  const [existing, setExisting]             = useState<
    { name: string; product_name: string; series: string[]; shared_pool_id?: number | null }[] | null
  >(null);
  const [pickedKey, setPickedKey]           = useState<string>("");
  const [totalBoxes, setTotalBoxes]         = useState<number>(42);
  const [perBox, setPerBox]                 = useState<number>(240);
  const [hasLoose, setHasLoose]             = useState<boolean>(true);
  const [looseQty, setLooseQty]             = useState<number>(160);
  const [series, setSeries]                 = useState("");
  const [kmText, setKmText]                 = useState("");
  const [boxText, setBoxText]               = useState("");
  const [busy, setBusy]                     = useState(false);
  const { flashes, push, dismiss }          = useFlashes();

  const kmFileRef  = useRef<HTMLInputElement>(null);
  const boxFileRef = useRef<HTMLInputElement>(null);

  // Dropdown mode: load the existing loyihas once so admin can pick one.
  useEffect(() => {

    let cancelled = false;
    api.listProjects().then((rows: ProjectSummary[]) => {
      if (cancelled) return;
      const groups = new Map<string, { name: string; product_name: string; series: string[]; shared_pool_id?: number | null }>();
      for (const p of rows) {
        const key = `${p.name}::${p.product_name}`;
        let g = groups.get(key);
        if (!g) { g = { name: p.name, product_name: p.product_name, series: [], shared_pool_id: p.shared_pool_id }; groups.set(key, g); }
        if (p.series) g.series.push(p.series);
      }
      const list = Array.from(groups.values())
                        .sort((a, b) => a.name.localeCompare(b.name));
      setExisting(list);
    }).catch(() => setExisting([]));
    return () => { cancelled = true; };
  }, [pickFromExisting, isAdditional]);

  // Series already used inside the picked product group — surfaces a client-
  // side warning if the admin retypes one instead of a new batch code.
  const pickedGroup = useMemo(() => {
    if (!pickFromExisting || !pickedKey || !existing) return null;
    return existing.find(g => `${g.name}::${g.product_name}` === pickedKey) || null;
  }, [existing, pickedKey, pickFromExisting]);
  const seriesClash = !!(pickedGroup && series.trim() && pickedGroup.series.includes(series.trim()));

  function onPickExisting(key: string) {
    setPickedKey(key);
    const g = existing?.find(x => `${x.name}::${x.product_name}` === key);
    if (g) { setName(g.name); setProductName(g.product_name); }
    else   { setName(""); setProductName(""); }
  }
  const inheritedPool = existing?.find(g => g.name === name.trim() && g.product_name === productName.trim())?.shared_pool_id;
  const dropdownLocked = pickFromExisting && !!pickedKey;

  const batchMode = sharedMode && !inheritedPool;
  const looseCount = batchMode ? seriesPlans.filter(r => r.has_loose).length : (hasLoose ? 1 : 0);
  const fullBoxes = Math.max(0, totalBoxes - looseCount);
  const plannedKm = batchMode ? sharedKm : fullBoxes * perBox + (hasLoose ? looseQty : 0);
  const seriesBoxes = seriesPlans.reduce((sum, row) => sum + row.total_boxes, 0);
  const seriesKm = seriesPlans.reduce((sum, row) => sum + row.km_quantity, 0);
  const rowExpected = (r: SeriesPlan) => (r.total_boxes - (r.has_loose ? 1 : 0)) * perBox + (r.has_loose ? r.loose_qty : 0);
  function updateSeries(index: number, patch: Partial<SeriesPlan>) {
    setSeriesPlans(rows => rows.map((row, i) => i === index ? { ...row, ...patch } : row));
  }
  function toggleShared(on: boolean) {
    if (on && !seriesPlans.length) {
      setSharedKm(plannedKm);
      setSeriesPlans([{ series, total_boxes: totalBoxes, km_quantity: plannedKm, has_loose: hasLoose, loose_qty: hasLoose ? looseQty : 0 }]);
    }
    setSharedMode(on);
  }

  const kmLoaded   = useMemo(
    () => kmText.split(/\r?\n/).filter(l => l.trim().length >= 20).length,
    [kmText],
  );
  const boxLoaded  = useMemo(
    () => boxText.split(/\r?\n/).filter(l => l.trim().length >= 18).length,
    [boxText],
  );

  const planErrors: string[] = [];
  if (batchMode) {
    if (![totalBoxes, perBox, sharedKm].every(n => Number.isInteger(n) && n > 0)) planErrors.push("Loyiha miqdorlari musbat butun son bo'lishi kerak");
    if (!seriesPlans.length) planErrors.push("Kamida bitta seriya kiriting");
    const names = new Set<string>();
    seriesPlans.forEach((row, i) => {
      const label = row.series.trim() || `${i + 1}-seriya`;
      if (!row.series.trim() || names.has(row.series.trim())) planErrors.push(`${label}: seriya nomi bo'sh yoki takrorlangan`);
      names.add(row.series.trim());
      if (![row.total_boxes, row.km_quantity].every(n => Number.isInteger(n) && n > 0)) planErrors.push(`${label}: quti va KM soni musbat butun son bo'lishi kerak`);
      if (row.has_loose && (!Number.isInteger(row.loose_qty) || row.loose_qty < 1 || row.loose_qty >= perBox)) planErrors.push(`${label}: loose miqdori 1–${perBox - 1} bo'lishi kerak`);
      if (row.km_quantity !== rowExpected(row)) planErrors.push(`${label}: quti rejasiga ko'ra ${rowExpected(row)} KM bo'lishi kerak`);
    });
    if (seriesBoxes !== totalBoxes) planErrors.push(`Seriyalar qutisi ${seriesBoxes}, loyiha rejasi ${totalBoxes}`);
    if (seriesKm !== sharedKm) planErrors.push(`Seriyalar KM soni ${seriesKm}, loyiha rejasi ${sharedKm}`);
    if (kmLoaded !== sharedKm || boxLoaded !== totalBoxes) planErrors.push(`Yuklangan KM ${kmLoaded}/${sharedKm}, SSCC ${boxLoaded}/${totalBoxes} — aniq teng bo'lishi kerak`);
  }

  async function mergeFile(kind: "km" | "box", file: File) {
    try {
      const res = await api.parseFile(kind, file);
      if (kind === "km") {
        const existing = new Set(kmText.split(/\r?\n/).map(x => x.trim()).filter(Boolean));
        const merged = [...existing];
        for (const c of res.codes) if (!existing.has(c)) merged.push(c);
        setKmText(merged.join("\n"));
        push("hit", `${res.count} KM fayldan qo'shildi (${res.warnings.length} ogohlantirish)`);
      } else {
        const existing = new Set(boxText.split(/\r?\n/).map(x => x.trim()).filter(Boolean));
        const merged = [...existing];
        for (const c of res.codes) if (!existing.has(c)) merged.push(c);
        setBoxText(merged.join("\n"));
        push("hit", `${res.count} SSCC fayldan qo'shildi (${res.warnings.length} ogohlantirish)`);
      }
    } catch (e: any) {
      push("err", String(e.message || e));
    }
  }

  async function submit() {
    if (pickFromExisting && !pickedKey) {
      push("err", "Mavjud mahsulotni ro'yxatdan tanlang yoki 'Yangi loyiha' bosing");
      return;
    }
    if (!name.trim() || !productName.trim()) {
      push("err", "Loyiha nomi va mahsulot to'ldirilishi kerak");
      return;
    }
    if (!batchMode && !series.trim()) {
      push("err", "Seriya (batch) kiritilishi shart");
      return;
    }
    if (!batchMode && seriesClash) {
      push("err", `Seriya "${series.trim()}" bu mahsulotda allaqachon mavjud`);
      return;
    }
    if (batchMode && planErrors.length) { push("err", planErrors.join(" · ")); return; }
    setBusy(true);
    try {
      if (batchMode) {
        await api.createSharedProject({ name, product_name: productName, total_boxes: totalBoxes,
          per_box: perBox, total_km: sharedKm, series_plans: seriesPlans.map(r => ({ ...r, series: r.series.trim(), loose_qty: r.has_loose ? r.loose_qty : 0 })),
          km_codes_text: kmText, box_codes_text: boxText });
        onGroupCreated();
        return;
      }
      const state = await api.createProject({
        name, product_name: productName,
        total_boxes: totalBoxes, per_box: perBox,
        has_loose: hasLoose, loose_qty: hasLoose ? looseQty : 0,
        series: series.trim(),
        km_codes_text: inheritedPool ? "" : kmText, box_codes_text: inheritedPool ? "" : boxText,
        shared_pool: sharedMode, shared_pool_id: inheritedPool || undefined,
      });
      onCreated(state.project.id);
    } catch (e: any) {
      push("err", String(e.message || e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="mx-auto max-w-5xl px-6 py-8">
      <Toaster flashes={flashes} onDismiss={dismiss} />

      <div className="mb-6 flex items-center justify-between gap-4">
        <button onClick={onCancel} className="text-muted hover:text-text inline-flex items-center gap-1">
          <ArrowLeft className="size-4" /> Ortga
        </button>
        <div className="text-right">
          <div className="text-3xl font-extrabold tracking-tight text-accent">
            {isAdditional || pickFromExisting ? "Yangi seriya" : "Yangi loyiha"}
          </div>
          <div className="text-muted text-sm">
            {isAdditional
              ? <>Mahsulot: <b className="text-text">{presetName}</b> — yangi seriyaning ma'lumotlarini kiriting</>
              : pickFromExisting
                ? (dropdownLocked
                    ? <>Mahsulot: <b className="text-text">{name}</b> — yangi seriyaning ma'lumotlarini kiriting</>
                    : "Mavjud mahsulotni tanlang, so'ng yangi seriyani sozlang")
                : "Sozlash — barcha ma'lumotlarni bir marta kiriting"}
          </div>
        </div>
      </div>

      <Card className="mb-4">
        <CardHead title="Loyiha ma'lumotlari" right={<Badge tone="warning"><Sparkles className="size-3" /> Sozlash</Badge>} />

        {pickFromExisting && !isAdditional ? (
          <div className="grid grid-cols-1 gap-4">
            <Field label="Mavjud mahsulotni tanlang *"
                   hint="Xato yozib qo'yish oldini olish uchun ro'yxatdan tanlang">
              <select
                value={pickedKey}
                onChange={e => onPickExisting(e.target.value)}
                className="h-11 w-full rounded-lg border border-border bg-surface px-3 text-sm
                           focus:border-accent focus:ring-2 focus:ring-accent/30 outline-none"
              >
                <option value="">— tanlang —</option>
                {existing === null && <option disabled>Yuklanmoqda…</option>}
                {existing && existing.length === 0 && (
                  <option disabled>Hali birorta mahsulot yaratilmagan</option>
                )}
                {existing?.map(g => (
                  <option key={`${g.name}::${g.product_name}`}
                          value={`${g.name}::${g.product_name}`}>
                    {g.name} — {g.product_name} ({g.series.length} seriya)
                  </option>
                ))}
              </select>
            </Field>
            {dropdownLocked && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
                <Field label="Loyiha nomi (mahsulotdan olindi)">
                  <Input value={name} disabled />
                </Field>
                <Field label="Mahsulot nomi (mahsulotdan olindi)">
                  <Input value={productName} disabled />
                </Field>
              </div>
            )}
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            <Field label={isAdditional ? "Loyiha nomi (mahsulotdan olindi)" : "Loyiha nomi"}>
              <Input value={name} onChange={e => setName(e.target.value)}
                     placeholder="masalan: Salbucort 2026-Q3"
                     disabled={isAdditional} />
            </Field>
            <Field label={isAdditional ? "Mahsulot nomi (mahsulotdan olindi)" : "Mahsulot nomi"}>
              <Input value={productName} onChange={e => setProductName(e.target.value)}
                     placeholder="masalan: Salbucort 250mg"
                     disabled={isAdditional} />
            </Field>
          </div>
        )}

        {!batchMode && <>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
          <Field label="Seriya (batch) *"
                 hint={seriesClash
                    ? "Bu seriya shu mahsulotda allaqachon mavjud — boshqasini kiriting"
                    : "ishlab chiqarish partiyasi — Kod Qidiruv sahifasida ko'rinadi"}>
            <Input value={series} onChange={e => setSeries(e.target.value)}
                   placeholder="masalan: L2026-05-A"
                   className={seriesClash ? "border-danger focus:border-danger focus:ring-danger/30" : ""} />
          </Field>
        </div>

        </>}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4">
          <Field label="Umumiy qutilar soni (loose bilan birga)"
                 hint="masalan 42 — shundan 41 to'liq + 1 loose">
            <Input type="number" min={1} value={totalBoxes}
                   onChange={e => setTotalBoxes(+e.target.value || 0)} />
          </Field>
          <Field label="Karobkadagi dona soni (to'liq quti)">
            <Input type="number" min={1} value={perBox}
                   onChange={e => setPerBox(+e.target.value || 0)} />
          </Field>
        </div>

        {batchMode ? <div className="mt-4"><Field label="Umumiy KM soni (barcha seriyalar)" hint="Pastdagi seriyalar va yuklangan KM ro'yxati shu miqdorga aniq teng bo'lishi kerak"><Input type="number" min={1} value={sharedKm} onChange={e => setSharedKm(Number(e.target.value))} /></Field></div> : <>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-4 items-end">
          <label className="flex items-center gap-3 h-11">
            <input type="checkbox" className="size-4 accent-[hsl(var(--accent))]"
                   checked={hasLoose} onChange={e => setHasLoose(e.target.checked)} />
            <span className="text-sm">Loose pack bor (oxirgi quti kam to'ldirilgan)</span>
          </label>
          {hasLoose && (
            <Field label="Loose paketdagi dona soni">
              <Input type="number" min={1} value={looseQty}
                     onChange={e => setLooseQty(+e.target.value || 0)} />
            </Field>
          )}
        </div>

        </>}
        <div className="mt-3 text-xs text-muted">
          MOD (businessPlaceId), productionOrderId, INN va API kalit — ish
          tugagach, ASL Belgisi ga yuborish oynasida so'raladi.
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat label="Umumiy qutilar" value={totalBoxes} tone="text" />
          <Stat label="To'liq qutilar" value={fullBoxes}  tone="text" />
          <Stat label="Har birida"      value={perBox}     tone="text" />
          <Stat label="Loose paket" value={batchMode ? `${looseCount} ta` : hasLoose ? `bor: ${looseQty}` : "yo'q"} tone="text" />
          <Stat label={batchMode ? "Loyiha jami KM rejasi" : `Jami reja (${fullBoxes} x ${perBox}${hasLoose ? ` + ${looseQty}` : ""})`}
                value={plannedKm} tone="accent" />
        </div>
      </Card>

      <div className="mb-4 rounded-xl border border-accent/30 bg-surface p-4">
        {inheritedPool ? <p className="text-accent font-semibold">Bu seriya loyiha umumiy KM va SSCC ro'yxatidan foydalanadi. Qayta yuklash kerak emas. Boshqa seriyada ishlatilgan kod rad etiladi.</p> :
        <label className="flex items-start gap-3"><input type="checkbox" checked={sharedMode} onChange={e => toggleShared(e.target.checked)} disabled={isAdditional || !!pickedKey} /><span><b>Loyiha darajasida umumiy KM va SSCC ro'yxati</b><br /><span className="text-sm text-muted">Barcha seriyalarni pastda rejalashtiring va umumiy kodlarni bir marta yuklang. Har bir seriya alohida ish jarayoniga ega bo'ladi. Belgilanmasa, hozirgi alohida ro'yxat tartibi saqlanadi.</span></span></label>}
      </div>
      {batchMode && <Card className="mb-4">
        <CardHead title="Seriyalar rejasi" right={<Badge tone="accent">{seriesPlans.length} seriya</Badge>} />
        <p className="text-sm text-muted mb-3">Har bir quti uchun bitta SSCC. To'liq quti sig'imi yuqoridagi {perBox} dona; loose quti har bir seriyada alohida belgilanadi.</p>
        <div className="space-y-4">{seriesPlans.map((row, i) => <fieldset key={i} disabled={busy} className="rounded-lg border border-border p-3 space-y-3">
          <legend className="text-sm font-bold">{i + 1}-seriya</legend>
          <div className="grid gap-3 md:grid-cols-3">
            <Field label="Seriya (batch)"><Input value={row.series} onChange={e => updateSeries(i, { series: e.target.value })} /></Field>
            <Field label="SSCC / quti soni (loose bilan)"><Input type="number" min={1} value={row.total_boxes} onChange={e => updateSeries(i, { total_boxes: Number(e.target.value) })} /></Field>
            <Field label="KM dona soni"><Input type="number" min={1} value={row.km_quantity} onChange={e => updateSeries(i, { km_quantity: Number(e.target.value) })} /></Field>
          </div>
          <div className="flex flex-wrap gap-4 items-center">
            <label className="flex gap-2 items-center"><input type="checkbox" checked={row.has_loose} onChange={e => updateSeries(i, { has_loose: e.target.checked, loose_qty: 0 })} />Loose pack bor</label>
            {row.has_loose && <Field label="Loose paketdagi KM soni"><Input type="number" min={1} max={perBox - 1} value={row.loose_qty} onChange={e => updateSeries(i, { loose_qty: Number(e.target.value) })} /></Field>}
            <span className={row.km_quantity === rowExpected(row) ? "text-success text-sm" : "text-danger text-sm"}>Quti rejasiga ko'ra: {rowExpected(row)} KM</span>
            <button disabled={seriesPlans.length === 1} className="text-danger text-sm disabled:opacity-40" onClick={() => setSeriesPlans(rows => rows.filter((_, n) => n !== i))}>Seriyani olib tashlash</button>
          </div>
        </fieldset>)}</div>
        <Button className="mt-3" variant="outline" disabled={busy || seriesPlans.length >= 200} onClick={() => setSeriesPlans(rows => [...rows, { series: "", total_boxes: 1, km_quantity: perBox, has_loose: false, loose_qty: 0 }])}>+ Seriya qo'shish</Button>
        <p className="mt-3 font-semibold">Seriyalar jami: {seriesBoxes} / {totalBoxes} quti · {seriesKm} / {sharedKm} KM</p>
        {planErrors.length > 0 ? <ul role="status" className="mt-2 text-sm text-danger list-disc pl-5">{planErrors.map((error, i) => <li key={i}>{error}</li>)}</ul> : <p className="mt-2 text-success">Seriyalar va yuklangan kodlar loyiha rejasiga to'liq mos.</p>}
      </Card>}
      {!inheritedPool && <>
      <div className="mb-3 rounded-lg border border-border bg-surface2/40 p-3 text-xs text-muted">
        <b className="text-text">{sharedMode ? "Umumiy loyiha: ikkala ro'yxat ham majburiy. Barcha seriyalar uchun jami kodlarni yuklang." : "Ikkalasi ham ixtiyoriy."}</b>{" "}
        {batchMode ? "Yuklangan KM va SSCC soni yuqoridagi loyiha va seriyalar rejasiga aniq teng bo'lishi shart." : "Ro'yxat yuklansa, faqat undagi kodlar qabul qilinadi. Bo'sh qoldirilsa, istalgan kod qabul qilinadi; takrorlar rad etiladi."}
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHead
            title={sharedMode ? "Loyiha uchun barcha KM kodlar (majburiy)" : "KM kodlar ro'yxati (ixtiyoriy)"}
            right={
              <>
                <Badge tone={kmLoaded === 0 ? "neutral"
                              : (batchMode ? kmLoaded === plannedKm : kmLoaded >= plannedKm) ? "success" : "warning"}>
                  {kmLoaded === 0 && !batchMode ? "ixtiyoriy" : `${kmLoaded} / ${plannedKm}`}
                </Badge>
                <Button variant="outline" size="sm"
                        onClick={() => kmFileRef.current?.click()}>
                  <Upload className="size-3" /> Fayl
                </Button>
                <input type="file" hidden ref={kmFileRef}
                       accept=".csv,.tsv,.txt,.xlsx,.xlsm,.xls"
                       onChange={e => {
                         const f = e.target.files?.[0];
                         if (f) mergeFile("km", f);
                         e.currentTarget.value = "";
                       }} />
              </>
            }
          />
          <Textarea rows={10} value={kmText} onChange={e => setKmText(e.target.value)}
                    placeholder={batchMode ? "Barcha seriyalar uchun KM kodlarni yuklang yoki kiriting" : "Bo'sh qoldirsa — istalgan KM qabul qilinadi. Yuklansa — faqat ro'yxatdagilari."} />
        </Card>

        <Card>
          <CardHead
            title={sharedMode ? "Loyiha uchun barcha SSCC kodlar (majburiy)" : "Quti (SSCC) kodlari (ixtiyoriy)"}
            right={
              <>
                <Badge tone={boxLoaded === 0 ? "neutral"
                              : (batchMode ? boxLoaded === totalBoxes : boxLoaded >= totalBoxes) ? "success" : "warning"}>
                  {boxLoaded === 0 && !batchMode ? "ixtiyoriy" : `${boxLoaded} / ${totalBoxes}`}
                </Badge>
                <Button variant="outline" size="sm"
                        onClick={() => boxFileRef.current?.click()}>
                  <Upload className="size-3" /> Fayl
                </Button>
                <input type="file" hidden ref={boxFileRef}
                       accept=".csv,.tsv,.txt,.xlsx,.xlsm,.xls"
                       onChange={e => {
                         const f = e.target.files?.[0];
                         if (f) mergeFile("box", f);
                         e.currentTarget.value = "";
                       }} />
              </>
            }
          />
          <Textarea rows={10} value={boxText} onChange={e => setBoxText(e.target.value)}
                    placeholder={batchMode ? "Barcha seriyalar uchun SSCC kodlarni yuklang yoki kiriting" : "Bo'sh qoldirsa — istalgan SSCC ishlaydi. Yuklansa — faqat ro'yxatdagilari."} />
        </Card>
      </div>

      </>}
      <div className="mt-6 flex items-center justify-between gap-3">
        <div className="text-sm text-muted flex items-center gap-3">
          <PackageOpen className="size-4" /> {totalBoxes} quti
          <PackageCheck className="size-4 ml-3" /> {plannedKm} KM rejalashtirilgan
        </div>
        <div className="flex gap-2">
          <Button variant="secondary" onClick={onCancel} disabled={busy}>Bekor</Button>
          <Button variant="primary" size="lg" onClick={submit} disabled={busy || (batchMode && planErrors.length > 0)}>
            <Play className="size-4" /> {busy ? "Yaratilmoqda…" : "Ishni boshlash"}
          </Button>
        </div>
      </div>
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: string | number; tone: "text" | "accent" }) {
  return (
    <div className="rounded-lg border border-border bg-surface2/40 p-3">
      <div className={"text-lg font-bold " + (tone === "accent" ? "text-accent" : "text-text")}>
        {value}
      </div>
      <div className="text-[11px] uppercase tracking-wide text-muted mt-0.5">{label}</div>
    </div>
  );
}
