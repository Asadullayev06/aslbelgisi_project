import { useEffect, useMemo, useState, useRef } from "react";
import { ArrowLeft, Play, Upload, Sparkles, PackageOpen, PackageCheck } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card, CardHead } from "@/components/ui/Card";
import { Field, Input, Textarea } from "@/components/ui/Input";
import { Badge } from "@/components/ui/Badge";
import { Toaster, useFlashes } from "@/components/ui/Toast";
import { api } from "@/api";
import type { ProjectSummary } from "@/types";

interface Props {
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

export function Setup({ onCreated, onCancel, presetName, presetProduct, pickFromExisting }: Props) {
  const [sharedMode, setSharedMode] = useState(false);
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

  const fullBoxes  = Math.max(0, totalBoxes - (hasLoose ? 1 : 0));
  const plannedKm  = fullBoxes * perBox + (hasLoose ? looseQty : 0);

  const kmLoaded   = useMemo(
    () => kmText.split(/\r?\n/).filter(l => l.trim().length >= 20).length,
    [kmText],
  );
  const boxLoaded  = useMemo(
    () => boxText.split(/\r?\n/).filter(l => l.trim().length >= 18).length,
    [boxText],
  );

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
    if (!series.trim()) {
      push("err", "Seriya (batch) kiritilishi shart");
      return;
    }
    if (seriesClash) {
      push("err", `Seriya "${series.trim()}" bu mahsulotda allaqachon mavjud`);
      return;
    }
    setBusy(true);
    try {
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

        <div className="mt-3 text-xs text-muted">
          MOD (businessPlaceId), productionOrderId, INN va API kalit — ish
          tugagach, ASL Belgisi ga yuborish oynasida so'raladi.
        </div>

        <div className="mt-4 grid grid-cols-2 md:grid-cols-5 gap-3">
          <Stat label="Umumiy qutilar" value={totalBoxes} tone="text" />
          <Stat label="To'liq qutilar" value={fullBoxes}  tone="text" />
          <Stat label="Har birida"      value={perBox}     tone="text" />
          <Stat label="Loose paket"     value={hasLoose ? `bor · ${looseQty}` : "yo'q"} tone="text" />
          <Stat label={`Jami reja (${fullBoxes}×${perBox}${hasLoose ? ` + ${looseQty}` : ""})`}
                value={plannedKm} tone="accent" />
        </div>
      </Card>

      <div className="mb-4 rounded-xl border border-accent/30 bg-surface p-4">
        {inheritedPool ? <p className="text-accent font-semibold">Bu seriya loyiha umumiy KM va SSCC ro'yxatidan foydalanadi. Qayta yuklash kerak emas. Boshqa seriyada ishlatilgan kod rad etiladi.</p> :
        <label className="flex items-start gap-3"><input type="checkbox" checked={sharedMode} onChange={e => setSharedMode(e.target.checked)} disabled={isAdditional || !!pickedKey} /><span><b>Loyiha darajasida umumiy KM va SSCC ro'yxati</b><br /><span className="text-sm text-muted">Yangi loyiha uchun: barcha seriyalarning kodlarini bir marta yuklang. Keyingi seriyalar shu ro'yxatdan foydalanadi. Belgilanmasa, hozirgi alohida ro'yxat tartibi saqlanadi.</span></span></label>}
      </div>
      {!inheritedPool && <>
      <div className="mb-3 rounded-lg border border-border bg-surface2/40 p-3 text-xs text-muted">
        <b className="text-text">{sharedMode ? "Umumiy loyiha: ikkala ro'yxat ham majburiy. Barcha seriyalar uchun jami kodlarni yuklang." : "Ikkalasi ham ixtiyoriy."}</b>{" "}
        Agar KM ro'yxati yuklansangiz — skanerlashda faqat ro'yxatdagi
        kodlar qabul qilinadi. Agar SSCC ro'yxati yuklansangiz — quti
        yopilganda faqat ro'yxatdagi SSCC ishlaydi. Bo'sh qoldirsangiz —
        istalgan kod qabul qilinadi (takrorlar baribir rad etiladi).
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <Card>
          <CardHead
            title={sharedMode ? "Loyiha uchun barcha KM kodlar (majburiy)" : "KM kodlar ro'yxati (ixtiyoriy)"}
            right={
              <>
                <Badge tone={kmLoaded === 0 ? "neutral"
                              : kmLoaded >= plannedKm ? "success" : "warning"}>
                  {kmLoaded === 0 ? "ixtiyoriy" : `${kmLoaded} / ${plannedKm}`}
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
                    placeholder="Bo'sh qoldirsa — istalgan KM qabul qilinadi. Yuklansa — faqat ro'yxatdagilari." />
        </Card>

        <Card>
          <CardHead
            title={sharedMode ? "Loyiha uchun barcha SSCC kodlar (majburiy)" : "Quti (SSCC) kodlari (ixtiyoriy)"}
            right={
              <>
                <Badge tone={boxLoaded === 0 ? "neutral"
                              : boxLoaded >= totalBoxes ? "success" : "warning"}>
                  {boxLoaded === 0 ? "ixtiyoriy" : `${boxLoaded} / ${totalBoxes}`}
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
                    placeholder="Bo'sh qoldirsa — istalgan SSCC ishlaydi. Yuklansa — faqat ro'yxatdagilari." />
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
          <Button variant="primary" size="lg" onClick={submit} disabled={busy}>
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
