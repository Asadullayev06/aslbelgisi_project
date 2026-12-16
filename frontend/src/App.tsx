import { SharedPoolPanel } from "@/components/SharedPoolPanel";
import { KmUtilisation } from "@/pages/KmUtilisation";
import { useCallback, useEffect, useState } from "react";
import { Boxes, Plus, LogOut, Shield, HardHat, ScanBarcode, Package, ArrowRight, ScanLine, Layers, Search, ClipboardList, ArrowLeft, Settings, Trash2, Pencil, Check, X, Sun, Moon, Barcode, Printer, ShoppingCart } from "lucide-react";
import { Button } from "@/components/ui/Button";
import { Card, CardHead } from "@/components/ui/Card";
import { Badge } from "@/components/ui/Badge";
import { Input } from "@/components/ui/Input";
import { Setup } from "@/pages/Setup";
import { SetupInventory } from "@/pages/SetupInventory";
import { Scan } from "@/pages/Scan";
import { ScanInventory } from "@/pages/ScanInventory";
import { Login } from "@/pages/Login";
import { GtinStock } from "@/pages/GtinStock";
import { KmOrders } from "@/pages/KmOrders";
import { Inspector } from "@/pages/Inspector";
import { CustomAggregation } from "@/pages/CustomAggregation";
import { CodeSearch } from "@/pages/CodeSearch";
import { AdminSettings } from "@/pages/AdminSettings";
import { SsccGenerator } from "@/pages/SsccGenerator";
import { BarTenderCsv } from "@/pages/BarTenderCsv";
import { SetupReporting } from "@/pages/SetupReporting";
import { ScanReporting } from "@/pages/ScanReporting";
import { BoxCheck } from "@/pages/BoxCheck";
import { SetupBoxCheck } from "@/pages/SetupBoxCheck";
import { Certification } from "@/pages/Certification";
import { api, setUnauthorizedHandler } from "@/api";
import { AuthContext, isAdmin, useAuth, type User } from "@/auth";
import { useDesign, DesignSwitch } from "@/design";
import { AppShell, type NavDest } from "@/components/AppShell";
import type { ProjectSummary } from "@/types";

type Route =
  | { kind: "home" }
  | { kind: "modeChooser" }                 // NEW: agg vs inventory
  | { kind: "picker" }                       // aggregation projects
  | { kind: "setup"; presetName?: string; presetProduct?: string; pickFromExisting?: boolean }
  | { kind: "scan"; projectId: number }
  | { kind: "invPicker" }                    // NEW: inventory projects
  | { kind: "invSetup"; presetName?: string; presetProduct?: string; pickFromExisting?: boolean }
  | { kind: "invScan"; projectId: number }   // NEW
  | { kind: "repPicker" }                    // Reporting projects
  | { kind: "repSetup"; presetName?: string; presetProduct?: string; pickFromExisting?: boolean }
  | { kind: "repScan"; projectId: number }
  | { kind: "stock" }
  | { kind: "kmOrders" }
  | { kind: "kmUtilisation" }
  | { kind: "inspector" }
  | { kind: "custom" }
  | { kind: "search" }
  | { kind: "sscc" }
  | { kind: "bartender" }
  | { kind: "bcPicker" }
  | { kind: "bcSetup"; presetName?: string; presetProduct?: string }
  | { kind: "bcScan"; projectId: number }
  | { kind: "certification" }
  | { kind: "admin" };

export default function App() {
  const [user, setUser] = useState<User | null>(null);
  const [authLoading, setAuthLoading] = useState(true);
  const [route, setRoute] = useState<Route>({ kind: "home" });

  // Bootstrap: is there already a valid cookie?
  useEffect(() => {
    api.me()
      .then(u => setUser(u as User))
      .catch(() => setUser(null))
      .finally(() => setAuthLoading(false));
  }, []);

  // Any 401 anywhere kicks us back to login.
  useEffect(() => {
    setUnauthorizedHandler(() => {
      setUser(null);
      setRoute({ kind: "home" });
    });
  }, []);

  const login = useCallback(async (username: string, password: string) => {
    const u = await api.login(username, password);
    setUser(u as User);
    setRoute({ kind: "home" });
  }, []);

  const logout = useCallback(async () => {
    try { await api.logout(); } catch { /* ignore */ }
    setUser(null);
    setRoute({ kind: "home" });
  }, []);

  if (authLoading) {
    return <div className="min-h-screen grid place-items-center text-muted">Yuklanmoqda…</div>;
  }

  return (
    <AuthContext.Provider value={{ user, loading: false, login, logout }}>
      {user ? (
        <Shell route={route} setRoute={setRoute} />
      ) : (
        <Login />
      )}
    </AuthContext.Provider>
  );
}


/** Chooses which chrome wraps the page: the new sidebar workspace or the
 *  original tile-picker flow. The page content itself (`ClassicShell`) is
 *  shared — only the surrounding navigation differs. */
function Shell({ route, setRoute }: { route: Route; setRoute: (r: Route) => void }) {
  const { variant } = useDesign();
  if (variant === "sidebar") {
    const navigate = (dest: NavDest) => setRoute(destToRoute(dest));
    const page = route.kind === "home"
      ? <Dashboard onNavigate={navigate} />
      : <ClassicShell route={route} setRoute={setRoute} />;
    return (
      <AppShell activeKey={activeKeyFor(route)} title={titleFor(route)} onNavigate={navigate}>
        {page}
      </AppShell>
    );
  }
  return <ClassicShell route={route} setRoute={setRoute} />;
}

function destToRoute(dest: NavDest): Route {
  switch (dest) {
    case "home":        return { kind: "home" };
    case "aggregation": return { kind: "picker" };
    case "inventory":   return { kind: "invPicker" };
    case "reporting":   return { kind: "repPicker" };
    case "boxcheck":    return { kind: "bcPicker" };
    case "certification": return { kind: "certification" };
    case "stock":       return { kind: "stock" };
    case "kmUtilisation": return { kind: "kmUtilisation" };
    case "kmOrders":    return { kind: "kmOrders" };
    case "inspector":   return { kind: "inspector" };
    case "custom":      return { kind: "custom" };
    case "search":      return { kind: "search" };
    case "sscc":        return { kind: "sscc" };
    case "bartender":   return { kind: "bartender" };
    case "admin":       return { kind: "admin" };
    default:            return { kind: "home" };
  }
}

function activeKeyFor(route: Route): NavDest | null {
  switch (route.kind) {
    case "home":                                     return "home";
    case "picker": case "setup": case "scan":        return "aggregation";
    case "invPicker": case "invSetup": case "invScan": return "inventory";
    case "repPicker": case "repSetup": case "repScan": return "reporting";
    case "bcPicker": case "bcSetup": case "bcScan":  return "boxcheck";
    case "certification": return "certification";
    case "stock":                                    return "stock";
    case "kmUtilisation": return "kmUtilisation";
    case "kmOrders":                                 return "kmOrders";
    case "inspector":                                return "inspector";
    case "custom":                                   return "custom";
    case "search":                                   return "search";
    case "sscc":                                     return "sscc";
    case "bartender":                                return "bartender";
    case "admin":                                    return "admin";
    case "modeChooser":                              return "home";
    default:                                         return null;
  }
}

function titleFor(route: Route): string {
  switch (route.kind) {
    case "home":                                     return "Boshqaruv paneli";
    case "picker": case "setup": case "scan":        return "Agregatsiya";
    case "invPicker": case "invSetup": case "invScan": return "Inventarizatsiya";
    case "repPicker": case "repSetup": case "repScan": return "Hisobot";
    case "bcPicker": case "bcSetup": case "bcScan":  return "Quti tekshiruvi";
    case "certification": return "Sertifikat / Akt";
    case "stock":                                    return "GTIN Ostatok";
    case "kmUtilisation": return "KM qo\'llash";
    case "kmOrders":                                 return "KM kod sotib olish";
    case "inspector":                                return "Marka Kod Tekshiruvi";
    case "custom":                                   return "Custom Aggregation";
    case "search":                                   return "Kod Qidiruv";
    case "sscc":                                     return "SSCC";
    case "bartender":                                return "BarTender CSV";
    case "admin":                                    return "Admin sozlamalari";
    case "modeChooser":                              return "Agregatsiya";
    default:                                          return "Asl Belgisi";
  }
}


function ClassicShell({ route, setRoute }: {
  route: Route;
  setRoute: (r: Route) => void;
}) {
  if (route.kind === "setup") {
    return <Setup onGroupCreated={() => setRoute({ kind: "picker" })} onCreated={id => setRoute({ kind: "scan", projectId: id })}
                  onCancel={() => setRoute({ kind: "picker" })}
                  presetName={route.presetName}
                  presetProduct={route.presetProduct}
                  pickFromExisting={route.pickFromExisting} />;
  }
  if (route.kind === "scan") {
    return <Scan projectId={route.projectId} onExit={() => setRoute({ kind: "picker" })} />;
  }
  if (route.kind === "stock") {
    return <GtinStock onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "kmUtilisation") return <KmUtilisation onExit={() => setRoute({ kind: "home" })} />;
  if (route.kind === "kmOrders") {
    return <KmOrders onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "inspector") {
    return <Inspector onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "custom") {
    return <CustomAggregation onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "search") {
    return <CodeSearch onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "picker") {
    return <Picker onOpen={id => setRoute({ kind: "scan", projectId: id })}
                   onNew={() => setRoute({ kind: "setup" })}
                   onNewSeriesPick={() => setRoute({ kind: "setup", pickFromExisting: true })}
                   onNewSeries={(name, productName) =>
                     setRoute({ kind: "setup",
                                presetName: name,
                                presetProduct: productName })}
                   onHome={() => setRoute({ kind: "modeChooser" })} />;
  }
  if (route.kind === "modeChooser") {
    return <ModeChooser onAggregation={() => setRoute({ kind: "picker" })}
                        onInventory={() => setRoute({ kind: "invPicker" })}
                        onReporting={() => setRoute({ kind: "repPicker" })}
                        onBoxCheck={() => setRoute({ kind: "bcPicker" })}
                        onHome={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "invPicker") {
    return <InvPicker onOpen={id => setRoute({ kind: "invScan", projectId: id })}
                      onNew={() => setRoute({ kind: "invSetup" })}
                      onNewSeriesPick={() => setRoute({ kind: "invSetup", pickFromExisting: true })}
                      onNewSeries={(name, productName) =>
                        setRoute({ kind: "invSetup",
                                   presetName: name, presetProduct: productName })}
                      onHome={() => setRoute({ kind: "modeChooser" })} />;
  }
  if (route.kind === "invSetup") {
    return <SetupInventory onCreated={id => setRoute({ kind: "invScan", projectId: id })}
                           onCancel={() => setRoute({ kind: "invPicker" })}
                           presetName={route.presetName}
                           presetProduct={route.presetProduct}
                           pickFromExisting={route.pickFromExisting} />;
  }
  if (route.kind === "invScan") {
    return <ScanInventory projectId={route.projectId}
                          onExit={() => setRoute({ kind: "invPicker" })} />;
  }
  if (route.kind === "repPicker") {
    return <RepPicker onOpen={id => setRoute({ kind: "repScan", projectId: id })}
                      onNew={() => setRoute({ kind: "repSetup" })}
                      onNewSeriesPick={() => setRoute({ kind: "repSetup", pickFromExisting: true })}
                      onNewSeries={(name, productName) =>
                        setRoute({ kind: "repSetup",
                                   presetName: name, presetProduct: productName })}
                      onHome={() => setRoute({ kind: "modeChooser" })} />;
  }
  if (route.kind === "repSetup") {
    return <SetupReporting onCreated={id => setRoute({ kind: "repScan", projectId: id })}
                           onCancel={() => setRoute({ kind: "repPicker" })}
                           presetName={route.presetName}
                           presetProduct={route.presetProduct}
                           pickFromExisting={route.pickFromExisting} />;
  }
  if (route.kind === "repScan") {
    return <ScanReporting projectId={route.projectId}
                          onExit={() => setRoute({ kind: "repPicker" })} />;
  }
  if (route.kind === "admin") {
    return <AdminSettings onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "sscc") {
    return <SsccGenerator onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "bartender") {
    return <BarTenderCsv onExit={() => setRoute({ kind: "home" })} />;
  }
  if (route.kind === "bcPicker") {
    return <BcPicker onOpen={id => setRoute({ kind: "bcScan", projectId: id })}
                     onNew={() => setRoute({ kind: "bcSetup" })}
                     onNewSeries={(name, productName) =>
                       setRoute({ kind: "bcSetup",
                                  presetName: name, presetProduct: productName })}
                     onHome={() => setRoute({ kind: "modeChooser" })} />;
  }
  if (route.kind === "bcSetup") {
    return <SetupBoxCheck onCreated={id => setRoute({ kind: "bcScan", projectId: id })}
                          onCancel={() => setRoute({ kind: "bcPicker" })}
                          presetName={route.presetName}
                          presetProduct={route.presetProduct} />;
  }
  if (route.kind === "bcScan") {
    return <BoxCheck projectId={route.projectId}
                     onExit={() => setRoute({ kind: "bcPicker" })} />;
  }
  if (route.kind === "certification") {
    return <Certification onExit={() => setRoute({ kind: "home" })} />;
  }
  return <Home onAggregation={() => setRoute({ kind: "modeChooser" })}
               onStock={() => setRoute({ kind: "stock" })}
               onKmUtilisation={() => setRoute({ kind: "kmUtilisation" })}
               onKmOrders={() => setRoute({ kind: "kmOrders" })}
               onInspector={() => setRoute({ kind: "inspector" })}
               onCustom={() => setRoute({ kind: "custom" })}
               onSearch={() => setRoute({ kind: "search" })}
               onSscc={() => setRoute({ kind: "sscc" })}
               onBartender={() => setRoute({ kind: "bartender" })}
               onAdmin={() => setRoute({ kind: "admin" })} />;
}


/** Chooser shown after clicking "Agregatsiya" on Home. */
function ModeChooser({ onAggregation, onInventory, onReporting, onBoxCheck, onHome }: {
  onAggregation: () => void; onInventory: () => void;
  onReporting: () => void; onBoxCheck: () => void; onHome: () => void;
}) {
  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <button onClick={onHome}
              className="text-muted hover:text-text inline-flex items-center gap-1 mb-4">
        <ArrowLeft className="size-4" /> Bosh sahifa
      </button>
      <div className="mb-8">
        <div className="text-3xl font-extrabold tracking-tight text-accent">
          Agregatsiya turini tanlang
        </div>
        <div className="text-muted text-sm mt-1">
          Loyihaning maqsadiga qarab tanlang
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
        <ToolCard
          icon={<Package className="size-8 text-accent" />}
          title="Haqiqiy Agregatsiya"
          subtitle="Karobkalarga joylash → Asl Belgisi ga rasmiy ommaviy agregatsiya so'rovi"
          onClick={onAggregation}
        />
        <ToolCard
          icon={<ClipboardList className="size-8 text-warning" />}
          title="Inventarizatsiya"
          subtitle="Omborni sanash — bir necha seriya, cheklangan miqdorsiz skanerlash, ASL ga yuborilmaydi"
          onClick={onInventory}
        />
        <ToolCard
          icon={<Layers className="size-8 text-accent2" />}
          title="Hisobot"
          subtitle="KM va SSCC ni bitta ro'yxatga skanerlash — faqat takrorlanish nazorati, Excel yuklab olish"
          onClick={onReporting}
        />
        <ToolCard
          icon={<Boxes className="size-8 text-accent2" />}
          title="Quti tekshiruvi"
          subtitle="SSCC bo'yicha ASL dan KM ro'yxatini olib, jismoniy quti tarkibi bilan solishtirish"
          onClick={onBoxCheck}
        />
      </div>
    </div>
  );
}


/** Inventory picker — same product-grouped structure as aggregation:
 *  product → series list → pick a series to scan into it. Each series is its
 *  own project and carries its own mode (ASL or manual). */
function InvPicker({ onOpen, onNew, onNewSeriesPick, onNewSeries, onHome }: {
  onOpen: (id: number) => void;
  onNew: () => void;
  onNewSeriesPick: () => void;
  onNewSeries: (name: string, productName: string) => void;
  onHome: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const load = () => {
    setErr(null);
    api.listProjects({ mode: "inventory" })
      .then(setProjects).catch(e => setErr(String(e)));
  };
  useEffect(load, []);

  const groups = projects ? groupByProduct(projects) : [];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <button onClick={onHome}
              className="text-muted hover:text-text inline-flex items-center gap-1 mb-4">
        <ArrowLeft className="size-4" /> Ortga
      </button>
      <div className="mb-6 flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <div className="text-3xl font-extrabold tracking-tight text-warning">
            Inventarizatsiya loyihalari
          </div>
          <div className="text-muted text-sm mt-1">
            Mahsulotni tanlang → seriyani tanlang → skanerlashni boshlang
          </div>
        </div>
        <div className="flex items-center gap-2">
          <NewInvSeriesTopButton onClick={onNewSeriesPick} disabled={(projects?.length ?? 0) === 0} />
          <NewInvProjectButton onClick={onNew} />
        </div>
      </div>

      <Card>
        <CardHead title="Mahsulotlar"
                  right={<Badge tone="neutral">{groups.length}</Badge>} />
        {err && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
            {err}
          </div>
        )}
        {!projects && !err && <div className="text-muted text-sm">Yuklanmoqda…</div>}
        {projects && projects.length === 0 && (
          <div className="text-muted text-sm py-6 text-center italic">
            Hali birorta inventarizatsiya loyihasi yaratilmagan.
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {groups.map(g => {
            const key = `${g.name}::${g.productName}`;
            const isOpen = openKey === key;
            return (
              <InvProductGroupRow key={key}
                                  group={g}
                                  isOpen={isOpen}
                                  onToggle={() => setOpenKey(isOpen ? null : key)}
                                  onOpen={onOpen}
                                  onAddSeries={() => onNewSeries(g.name, g.productName)}
                                  onChanged={load} />
            );
          })}
        </div>
      </Card>
    </div>
  );
}

/** One inventory product's card: click expands to its series, each opening
 *  the scan page. Series show their mode (ASL / manual) instead of capacity. */
function InvProductGroupRow({ group, isOpen, onToggle, onOpen, onAddSeries, onChanged }: {
  group: { name: string; productName: string; projects: ProjectSummary[] };
  isOpen: boolean;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onAddSeries: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="rounded-xl border border-border bg-surface2/40 overflow-hidden hover:border-warning/40 transition-colors">
      <button onClick={onToggle}
              className="w-full text-left p-4 hover:bg-surface2/70 transition-colors">
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-2 min-w-0">
            <ClipboardList className="size-4 text-warning shrink-0" />
            <span className="font-semibold truncate">{group.name}</span>
          </div>
          <Badge tone="warning">{group.projects.length} seriya</Badge>
        </div>
        <div className="text-sm text-muted truncate">{group.productName}</div>
        <div className="text-xs text-muted/80 mt-1">
          {isOpen ? "Yopish" : "Seriyalarni ochish"}
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-border bg-surface/40 p-3 flex flex-col gap-2">
          {group.projects.map(p => (
            <InvSeriesRow key={p.id} p={p} onOpen={onOpen} onChanged={onChanged} />
          ))}
          {admin && (
            <button
              onClick={(e) => { e.stopPropagation(); onAddSeries(); }}
              className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-warning/40
                         text-warning px-3 py-2 text-sm font-semibold hover:bg-warning/10 transition-colors"
            >
              <Plus className="size-4" /> Yangi seriya qo'shish
            </button>
          )}
        </div>
      )}
    </div>
  );
}

/** One inventory series row — shows its mode (ASL egalik / qo'lda) + admin
 *  rename/delete, opens the scan page on click. */
function InvSeriesRow({ p, onOpen, onChanged }: {
  p: ProjectSummary; onOpen: (id: number) => void; onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="group relative rounded-lg border border-border bg-surface2/40 hover:bg-surface2/70 hover:border-warning/40 transition-colors">
      <button onClick={() => onOpen(p.id)} className="w-full text-left px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-sm">
            <span className="font-mono text-muted shrink-0">seriya:</span>
            <span className="font-semibold truncate">{p.series || "—"}</span>
          </div>
          <Badge tone={p.asl_check_enabled ? "accent" : "warning"}>
            {p.asl_check_enabled ? "ASL egalik" : "qo'lda ro'yxat"}
          </Badge>
        </div>
      </button>
      {admin && (
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <ProjectAdminActions p={p} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}

function NewInvProjectButton({ onClick }: { onClick: () => void }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="warning" size="lg" onClick={onClick}>
      <Plus className="size-4" /> Yangi inventarizatsiya
    </Button>
  );
}

function NewInvSeriesTopButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="outline" size="lg" onClick={onClick} disabled={disabled}
            title={disabled ? "Avval inventarizatsiya yarating" : "Mavjud mahsulotga yangi seriya qo'shish"}>
      <Plus className="size-4" /> Yangi seriya qo'shish
    </Button>
  );
}


/** Reporting picker — same product-grouped structure as aggregation and
 *  inventory. Each series is a project; click one to open its scan page. */
function RepPicker({ onOpen, onNew, onNewSeriesPick, onNewSeries, onHome }: {
  onOpen: (id: number) => void;
  onNew: () => void;
  onNewSeriesPick: () => void;
  onNewSeries: (name: string, productName: string) => void;
  onHome: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [kindFilter, setKindFilter] = useState<"all" | "km" | "sscc" | "mixed">("all");
  const load = () => {
    setErr(null);
    api.listProjects({ mode: "reporting" })
      .then(setProjects).catch(e => setErr(String(e)));
  };
  useEffect(load, []);

  const filtered = (projects || []).filter(p => {
    if (kindFilter === "all") return true;
    return (p.report_kind || "sscc") === kindFilter;
  });
  const groups = projects ? groupByProduct(filtered) : [];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <button onClick={onHome}
              className="text-muted hover:text-text inline-flex items-center gap-1 mb-4">
        <ArrowLeft className="size-4" /> Ortga
      </button>
      <div className="mb-6 flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <div className="text-3xl font-extrabold tracking-tight text-accent">
            Hisobot loyihalari
          </div>
          <div className="text-muted text-sm mt-1">
            Mahsulotni tanlang → seriyani tanlang → skanerlashni boshlang
          </div>
        </div>
        <div className="flex items-center gap-2">
          <NewRepSeriesTopButton onClick={onNewSeriesPick} disabled={(projects?.length ?? 0) === 0} />
          <NewRepProjectButton onClick={onNew} />
        </div>
      </div>

      <Card>
        <CardHead title="Mahsulotlar"
                  right={<Badge tone="neutral">{groups.length}</Badge>} />
        {projects && projects.length > 0 && (
          <div className="mb-3 flex items-center gap-2 flex-wrap">
            <span className="text-xs uppercase tracking-widest text-muted">Tur:</span>
            <RepKindFilterButton label="Hammasi" value="all"    current={kindFilter} onClick={setKindFilter} />
            <RepKindFilterButton label="Faqat KM" value="km"    current={kindFilter} onClick={setKindFilter} />
            <RepKindFilterButton label="Faqat SSCC" value="sscc" current={kindFilter} onClick={setKindFilter} />
            <RepKindFilterButton label="KM + SSCC" value="mixed" current={kindFilter} onClick={setKindFilter} />
          </div>
        )}
        {err && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
            {err}
          </div>
        )}
        {!projects && !err && <div className="text-muted text-sm">Yuklanmoqda…</div>}
        {projects && projects.length === 0 && (
          <div className="text-muted text-sm py-6 text-center italic">
            Hali birorta hisobot loyihasi yaratilmagan.
          </div>
        )}
        {projects && projects.length > 0 && groups.length === 0 && (
          <div className="text-muted text-sm py-6 text-center italic">
            Bu turdagi hisobot yo'q. Filterni almashtiring.
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {groups.map(g => {
            const key = `${g.name}::${g.productName}`;
            const isOpen = openKey === key;
            return (
              <RepProductGroupRow key={key}
                                  group={g}
                                  isOpen={isOpen}
                                  onToggle={() => setOpenKey(isOpen ? null : key)}
                                  onOpen={onOpen}
                                  onAddSeries={() => onNewSeries(g.name, g.productName)}
                                  onChanged={load} />
            );
          })}
        </div>
      </Card>
    </div>
  );
}

function RepProductGroupRow({ group, isOpen, onToggle, onOpen, onAddSeries, onChanged }: {
  group: { name: string; productName: string; projects: ProjectSummary[] };
  isOpen: boolean;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onAddSeries: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="rounded-xl border border-border bg-surface2/40 overflow-hidden hover:border-accent/40 transition-colors">
      <button onClick={onToggle}
              className="w-full text-left p-4 hover:bg-surface2/70 transition-colors">
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-2 min-w-0">
            <Layers className="size-4 text-accent shrink-0" />
            <span className="font-semibold truncate">{group.name}</span>
          </div>
          <Badge tone="accent">{group.projects.length} seriya</Badge>
        </div>
        <div className="text-sm text-muted truncate">{group.productName}</div>
        <div className="text-xs text-muted/80 mt-1">
          {isOpen ? "Yopish" : "Seriyalarni ochish"}
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-border bg-surface/40 p-3 flex flex-col gap-2">
          {group.projects.map(p => (
            <RepSeriesRow key={p.id} p={p} onOpen={onOpen} onChanged={onChanged} />
          ))}
          {admin && (
            <button
              onClick={(e) => { e.stopPropagation(); onAddSeries(); }}
              className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-accent/40
                         text-accent px-3 py-2 text-sm font-semibold hover:bg-accent/10 transition-colors"
            >
              <Plus className="size-4" /> Yangi seriya qo'shish
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function RepSeriesRow({ p, onOpen, onChanged }: {
  p: ProjectSummary; onOpen: (id: number) => void; onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  const kind = p.report_kind || "sscc";
  const kindLabel = kind === "km" ? "faqat KM" : kind === "sscc" ? "faqat SSCC" : "KM + SSCC";
  return (
    <div className="group relative rounded-lg border border-border bg-surface2/40 hover:bg-surface2/70 hover:border-accent/40 transition-colors">
      <button onClick={() => onOpen(p.id)} className="w-full text-left px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-sm">
            <span className="font-mono text-muted shrink-0">seriya:</span>
            <span className="font-semibold truncate">{p.series || "—"}</span>
          </div>
          <Badge tone="accent">{kindLabel}</Badge>
        </div>
      </button>
      {admin && (
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <ProjectAdminActions p={p} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}

function RepKindFilterButton({ label, value, current, onClick }: {
  label: string;
  value: "all" | "km" | "sscc" | "mixed";
  current: "all" | "km" | "sscc" | "mixed";
  onClick: (v: "all" | "km" | "sscc" | "mixed") => void;
}) {
  const active = value === current;
  return (
    <button onClick={() => onClick(value)}
            className={
              "rounded-full px-3 py-1 text-xs font-semibold transition-colors border " +
              (active
                ? "bg-accent text-[hsl(var(--accent-fg))] border-accent"
                : "bg-surface2/40 text-muted border-border hover:text-text hover:border-accent/50")
            }>
      {label}
    </button>
  );
}


function NewRepProjectButton({ onClick }: { onClick: () => void }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="primary" size="lg" onClick={onClick}>
      <Plus className="size-4" /> Yangi hisobot
    </Button>
  );
}
function NewRepSeriesTopButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="outline" size="lg" onClick={onClick} disabled={disabled}
            title={disabled ? "Avval hisobot loyihasi yarating" : "Mavjud mahsulotga yangi seriya qo'shish"}>
      <Plus className="size-4" /> Yangi seriya qo'shish
    </Button>
  );
}


/** Quti-tekshiruvi picker — same product-grouped structure as inventory /
 *  reporting. Each series is a project; click one to open its scan page. */
function BcPicker({ onOpen, onNew, onNewSeries, onHome }: {
  onOpen: (id: number) => void;
  onNew: () => void;
  onNewSeries: (name: string, productName: string) => void;
  onHome: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const load = () => {
    setErr(null);
    api.listProjects({ mode: "box_check" })
      .then(setProjects).catch(e => setErr(String(e)));
  };
  useEffect(load, []);

  const groups = projects ? groupByProduct(projects) : [];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <button onClick={onHome}
              className="text-muted hover:text-text inline-flex items-center gap-1 mb-4">
        <ArrowLeft className="size-4" /> Ortga
      </button>
      <div className="mb-6 flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <div className="text-3xl font-extrabold tracking-tight text-accent2">
            Quti tekshiruvi loyihalari
          </div>
          <div className="text-muted text-sm mt-1">
            Mahsulotni tanlang → seriyani tanlang → SSCC skanerlashni boshlang
          </div>
        </div>
        <NewBcProjectButton onClick={onNew} />
      </div>

      <Card>
        <CardHead title="Mahsulotlar"
                  right={<Badge tone="neutral">{groups.length}</Badge>} />
        {err && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
            {err}
          </div>
        )}
        {!projects && !err && <div className="text-muted text-sm">Yuklanmoqda…</div>}
        {projects && projects.length === 0 && (
          <div className="text-muted text-sm py-6 text-center italic">
            Hali birorta Quti tekshiruvi loyihasi yaratilmagan.
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {groups.map(g => {
            const key = `${g.name}::${g.productName}`;
            const isOpen = openKey === key;
            return (
              <BcProductGroupRow key={key}
                                 group={g}
                                 isOpen={isOpen}
                                 onToggle={() => setOpenKey(isOpen ? null : key)}
                                 onOpen={onOpen}
                                 onAddSeries={() => onNewSeries(g.name, g.productName)}
                                 onChanged={load} />
            );
          })}
        </div>
      </Card>
    </div>
  );
}

function BcProductGroupRow({ group, isOpen, onToggle, onOpen, onAddSeries, onChanged }: {
  group: { name: string; productName: string; projects: ProjectSummary[] };
  isOpen: boolean;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onAddSeries: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="rounded-xl border border-border bg-surface2/40 overflow-hidden hover:border-accent2/40 transition-colors">
      <button onClick={onToggle}
              className="w-full text-left p-4 hover:bg-surface2/70 transition-colors">
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-2 min-w-0">
            <Boxes className="size-4 text-accent2 shrink-0" />
            <span className="font-semibold truncate">{group.name}</span>
          </div>
          <Badge tone="accent">{group.projects.length} seriya</Badge>
        </div>
        <div className="text-sm text-muted truncate">{group.productName}</div>
        <div className="text-xs text-muted/80 mt-1">
          {isOpen ? "Yopish" : "Seriyalarni ochish"}
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-border bg-surface/40 p-3 flex flex-col gap-2">
          {group.projects.map(p => (
            <BcSeriesRow key={p.id} p={p} onOpen={onOpen} onChanged={onChanged} />
          ))}
          {admin && (
            <button
              onClick={(e) => { e.stopPropagation(); onAddSeries(); }}
              className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-accent2/40
                         text-accent2 px-3 py-2 text-sm font-semibold hover:bg-accent2/10 transition-colors"
            >
              <Plus className="size-4" /> Yangi seriya qo'shish
            </button>
          )}
        </div>
      )}
    </div>
  );
}

function BcSeriesRow({ p, onOpen, onChanged }: {
  p: ProjectSummary; onOpen: (id: number) => void; onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="group relative rounded-lg border border-border bg-surface2/40 hover:bg-surface2/70 hover:border-accent2/40 transition-colors">
      <button onClick={() => onOpen(p.id)} className="w-full text-left px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-sm">
            <span className="font-mono text-muted shrink-0">seriya:</span>
            <span className="font-semibold truncate">{p.series || "—"}</span>
          </div>
          <Badge tone="accent">quti tekshiruvi</Badge>
        </div>
      </button>
      {admin && (
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <ProjectAdminActions p={p} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}

function NewBcProjectButton({ onClick }: { onClick: () => void }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="primary" size="lg" onClick={onClick}>
      <Plus className="size-4" /> Yangi Quti tekshiruvi
    </Button>
  );
}


/** Sidebar-mode landing page. Welcome + quick access to every module.
 *  Navigation goes through the shell's `onNavigate`, so no floating chrome. */
function Dashboard({ onNavigate }: { onNavigate: (dest: NavDest) => void }) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="mx-auto max-w-6xl px-7 py-7">
      <div className="mb-7">
        <h1 className="text-2xl font-extrabold tracking-tight">Xush kelibsiz, {user?.username}</h1>
        <p className="text-muted text-sm mt-1">Ish maydoni — asosiy modullar va vositalar</p>
      </div>

      <div className="text-[13px] font-bold text-text/70 mb-3">Asosiy modullar</div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4 mb-8">
        <ToolCard icon={<Package className="size-8 text-accent" />} title="Agregatsiya"
                  subtitle="Karobkalarga joylash va ommaviy agregatsiya"
                  onClick={() => onNavigate("aggregation")} />
        <ToolCard icon={<ClipboardList className="size-8 text-warning" />} title="Inventarizatsiya"
                  subtitle="Omborni sanash — cheklangan miqdorsiz skanerlash"
                  onClick={() => onNavigate("inventory")} />
        <ToolCard icon={<Layers className="size-8 text-accent" />} title="Hisobot"
                  subtitle="KM va SSCC ni ro'yxatga olish · Excel"
                  onClick={() => onNavigate("reporting")} />
        <ToolCard icon={<Boxes className="size-8 text-accent" />} title="Quti tekshiruvi"
                  subtitle="SSCC bo'yicha ASL dan KM ro'yxatini solishtirish"
                  onClick={() => onNavigate("boxcheck")} />
      </div>

      <div className="text-[13px] font-bold text-text/70 mb-3">Vositalar</div>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <ToolCard icon={<ScanLine className="size-8 text-accent" />} title="KM qo'llash" subtitle="ASLga KM qo'llash hisoboti" onClick={() => onNavigate("kmUtilisation")} />
        <ToolCard icon={<ShoppingCart className="size-8 text-accent" />} title="KM kod sotib olish"
                  subtitle="ASL Belgisi orqali KM chiqarish buyurtmasi"
                  onClick={() => onNavigate("kmOrders")} />
        <ToolCard icon={<Barcode className="size-8 text-accent" />} title="GTIN Ostatok"
                  subtitle="GTIN bo'yicha real vaqtdagi kompaniya qoldiqlari"
                  onClick={() => onNavigate("stock")} />
        <ToolCard icon={<ScanLine className="size-8 text-accent" />} title="Marka Kod Tekshiruvi"
                  subtitle="Bitta yoki bir nechta KM kod bo'yicha batafsil ma'lumot"
                  onClick={() => onNavigate("inspector")} />
        <ToolCard icon={<Layers className="size-8 text-accent" />} title="Custom Aggregation"
                  subtitle="CSV yuklab, guruhlarga bo'lib, ASL ga yuborish"
                  onClick={() => onNavigate("custom")} />
        <ToolCard icon={<Search className="size-8 text-accent" />} title="Kod Qidiruv"
                  subtitle="Ichki bazadan KM/quti kodini qidirish · Excel"
                  onClick={() => onNavigate("search")} />
        <ToolCard icon={<ScanBarcode className="size-8 text-accent" />} title="SSCC"
                  subtitle="20 raqamli ichki quti kodlarini yaratish · GS1"
                  onClick={() => onNavigate("sscc")} />
        <ToolCard icon={<Printer className="size-8 text-accent" />} title="BarTender CSV"
                  subtitle="KM kodlarni printerga tayyor CSV formatga aylantirish"
                  onClick={() => onNavigate("bartender")} />
        {admin && (
          <ToolCard icon={<Settings className="size-8 text-accent" />} title="Admin sozlamalari"
                    subtitle="Foydalanuvchilarni yaratish, tahrirlash va o'chirish"
                    onClick={() => onNavigate("admin")} />
        )}
      </div>
    </div>
  );
}


function Home({ onAggregation, onStock, onKmOrders, onKmUtilisation, onInspector, onCustom, onSearch, onSscc, onBartender, onAdmin }: {
  onAggregation: () => void;
  onStock: () => void;
  onKmOrders: () => void;
  onKmUtilisation: () => void;
  onInspector: () => void;
  onCustom: () => void;
  onSearch: () => void;
  onSscc: () => void;
  onBartender: () => void;
  onAdmin: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <div className="mb-8 flex items-center gap-3">
        <img src="/logo.webp" alt="Asl Belgisi" width={48} height={48}
             className="size-12 rounded-xl object-contain bg-white shadow-sm shrink-0" />
        <div>
          <div className="text-3xl font-extrabold tracking-tight text-accent">Asl Belgisi Ish maydoni</div>
          <div className="text-muted text-sm mt-1">Vositalar</div>
        </div>
      </div>

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
        <ToolCard
          icon={<Package className="size-8 text-accent" />}
          title="Agregatsiya"
          subtitle="Mahsulotlarni karobkalarga joylash va ommaviy agregatsiya"
          onClick={onAggregation}
        />
        <ToolCard
          icon={<ScanBarcode className="size-8 text-accent" />}
          title="GTIN Ostatok"
          subtitle="GTIN bo'yicha real vaqtdagi kompaniya qoldiqlarini ko'rish"
          onClick={onStock}
        />
        <ToolCard icon={<ScanLine className="size-8 text-accent" />} title="KM qo'llash" subtitle="ASLga KM qo'llash hisoboti" onClick={onKmUtilisation} />
        <ToolCard icon={<ShoppingCart className="size-8 text-accent" />} title="KM kod sotib olish"
                  subtitle="ASL Belgisi orqali KM chiqarish buyurtmasi" onClick={onKmOrders} />
        <ToolCard
          icon={<ScanLine className="size-8 text-accent" />}
          title="Marka Kod Tekshiruvi"
          subtitle="Bitta yoki bir nechta KM kod bo'yicha batafsil ma'lumot"
          onClick={onInspector}
        />
        <ToolCard
          icon={<Layers className="size-8 text-accent" />}
          title="Custom Aggregation"
          subtitle="CSV yuklab, guruhlarga bo'lib, bir bosishda ASL ga yuborish"
          onClick={onCustom}
        />
        <ToolCard
          icon={<Search className="size-8 text-accent" />}
          title="Kod Qidiruv"
          subtitle="Ichki bazadan KM/quti kodini qidirish · Excel yuklab olish"
          onClick={onSearch}
        />
        <ToolCard
          icon={<Barcode className="size-8 text-accent" />}
          title="SSCC"
          subtitle="20 raqamli ichki quti kodlarini yaratish · GS1 Mod-10 · Excel"
          onClick={onSscc}
        />
        <ToolCard
          icon={<Printer className="size-8 text-accent" />}
          title="BarTender CSV"
          subtitle="KM kodlarni printerga tayyor 5 ustunli CSV formatga aylantirish"
          onClick={onBartender}
        />
        {admin && (
          <ToolCard
            icon={<Settings className="size-8 text-accent" />}
            title="Admin sozlamalari"
            subtitle="Foydalanuvchilarni yaratish, tahrirlash va o'chirish"
            onClick={onAdmin}
          />
        )}
      </div>
    </div>
  );
}

function ToolCard({ icon, title, subtitle, onClick }: {
  icon: React.ReactNode; title: string; subtitle: string; onClick: () => void;
}) {
  return (
    <button
      onClick={onClick}
      className="text-left rounded-2xl border border-border bg-surface/70 backdrop-blur-sm p-6
                 hover:border-accent/50 hover:bg-surface2/70 transition-all group"
    >
      <div className="flex items-start justify-between gap-3">
        <div className="p-3 rounded-xl bg-accent/10">{icon}</div>
        <ArrowRight className="size-5 text-muted group-hover:text-accent transition-colors" />
      </div>
      <div className="mt-4">
        <div className="text-xl font-bold">{title}</div>
        <div className="text-sm text-muted mt-1">{subtitle}</div>
      </div>
    </button>
  );
}




/** One product's card in the picker: header shows the product + series
 *  count, click expands to show each series (project) inside, plus a
 *  "+ Yangi seriya" button that opens Setup with the product name locked. */
function ProductGroupRow({ group, isOpen, submittedCount, onToggle, onOpen,
                            onAddSeries, onChanged }: {
  group: { name: string; productName: string; projects: ProjectSummary[] };
  isOpen: boolean;
  submittedCount: number;
  onToggle: () => void;
  onOpen: (id: number) => void;
  onAddSeries: () => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="rounded-xl border border-border bg-surface2/40 overflow-hidden hover:border-accent/40 transition-colors">
      <button
        onClick={onToggle}
        className="w-full text-left p-4 hover:bg-surface2/70 transition-colors"
      >
        <div className="flex items-center justify-between gap-2 mb-1">
          <div className="flex items-center gap-2 min-w-0">
            <Boxes className="size-4 text-accent shrink-0" />
            <span className="font-semibold truncate">{group.name}</span>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <Badge tone="accent">{group.projects.length} seriya</Badge>
            {group.projects[0]?.shared_pool_id && <Badge tone="neutral">Umumiy kodlar</Badge>}
            {submittedCount > 0 && (
              <Badge tone="success">{submittedCount} yuborilgan</Badge>
            )}
          </div>
        </div>
        <div className="text-sm text-muted truncate">{group.productName}</div>
        <div className="text-xs text-muted/80 mt-1">
          {isOpen ? "Yopish" : "Seriyalarni ochish"}
        </div>
      </button>

      {isOpen && (
        <div className="border-t border-border bg-surface/40 p-3 flex flex-col gap-2">
          {group.projects[0]?.shared_pool_id && <SharedPoolPanel projectId={group.projects[0].id} />}
          {group.projects.map(p => (
            <SeriesRow key={p.id} p={p} onOpen={onOpen} onChanged={onChanged} />
          ))}
          {admin && (
            <button
              onClick={(e) => { e.stopPropagation(); onAddSeries(); }}
              className="flex items-center justify-center gap-2 rounded-lg border border-dashed border-accent/40
                         text-accent px-3 py-2 text-sm font-semibold hover:bg-accent/10 transition-colors"
            >
              <Plus className="size-4" /> Yangi seriya qo'shish
            </button>
          )}
        </div>
      )}
    </div>
  );
}


/** Compact row for one series inside a product group. Reuses the existing
 *  admin controls (rename / delete) via ProjectRow, but rendered inline. */
function SeriesRow({ p, onOpen, onChanged }: {
  p: ProjectSummary;
  onOpen: (id: number) => void;
  onChanged: () => void;
}) {
  const { user } = useAuth();
  const admin = isAdmin(user);
  return (
    <div className="group relative rounded-lg border border-border bg-surface2/40 hover:bg-surface2/70 hover:border-accent/40 transition-colors">
      <button onClick={() => onOpen(p.id)}
              className="w-full text-left px-3 py-2">
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-2 min-w-0 text-sm">
            <span className="font-mono text-muted shrink-0">seriya:</span>
            <span className="font-semibold truncate">{p.series || "—"}</span>
          </div>
          <Badge tone={p.status === "submitted" ? "success"
                        : p.status === "submitting" ? "warning" : "accent"}>
            {p.status}
          </Badge>
        </div>
        <div className="mt-1 text-[11px] text-muted flex gap-3">
          <span>Qutilar: <b className="text-text">{p.total_boxes}</b></span>
          <span>Har birida: <b className="text-text">{p.per_box}</b></span>
          {p.has_loose && <span>Loose: <b className="text-text">{p.loose_qty}</b></span>}
        </div>
      </button>
      {admin && (
        <div className="absolute top-1.5 right-1.5 flex gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
          <ProjectAdminActions p={p} onChanged={onChanged} />
        </div>
      )}
    </div>
  );
}


/** Admin pencil + trash split out from ProjectRow so SeriesRow can reuse it. */
function ProjectAdminActions({ p, onChanged }: {
  p: ProjectSummary; onChanged: () => void;
}) {
  const [editing, setEditing] = useState(false);
  const [name, setName] = useState(p.name);
  const [productName, setProductName] = useState(p.product_name);
  const [series, setSeries] = useState(p.series || "");
  const [busy, setBusy] = useState(false);

  async function save() {
    setBusy(true);
    try {
      await api.updateProject(p.id, {
        name: name.trim(),
        product_name: productName.trim(),
        series: series.trim(),
      });
      setEditing(false);
      onChanged();
    } catch (e: any) { alert(String(e.message || e)); }
    setBusy(false);
  }
  async function del(e: React.MouseEvent) {
    e.stopPropagation();
    const warn = p.status === "submitted"
      ? `Bu seriya (${p.series || p.name}) ASL ga yuborilgan. Butunlay o'chiramizmi?`
      : `Bu seriyani (${p.series || p.name}) butunlay o'chiramizmi? Bu amal ortga qaytmaydi.`;
    if (!confirm(warn)) return;
    setBusy(true);
    try { await api.deleteProject(p.id); onChanged(); }
    catch (e: any) { alert(String(e.message || e)); }
    setBusy(false);
  }
  return (
    <>
      {editing && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm p-4"
          onClick={(e) => { e.stopPropagation(); setEditing(false); setName(p.name); setProductName(p.product_name); setSeries(p.series || ""); }}
        >
          <div
            className="w-full max-w-sm rounded-xl border border-border bg-surface p-5 shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="mb-4">
              <div className="text-lg font-bold">Loyihani tahrirlash</div>
              <div className="text-xs text-muted mt-0.5">Loyiha nomi, mahsulot va seriyani o'zgartirish</div>
            </div>
            <div className="flex flex-col gap-3">
              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-widest text-muted">Loyiha nomi</span>
                <Input value={name} onChange={e => setName(e.target.value)} placeholder="Loyiha nomi" />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-widest text-muted">Mahsulot</span>
                <Input value={productName} onChange={e => setProductName(e.target.value)} placeholder="Mahsulot nomi" />
              </label>
              <label className="flex flex-col gap-1">
                <span className="text-[10px] uppercase tracking-widest text-muted">Seriya</span>
                <Input value={series} onChange={e => setSeries(e.target.value)} placeholder="Seriya" />
              </label>
            </div>
            <div className="mt-5 flex gap-2 justify-end">
              <Button variant="outline" onClick={(e) => { e.stopPropagation(); setEditing(false); setName(p.name); setProductName(p.product_name); setSeries(p.series || ""); }}>
                <X className="size-3.5" /> Bekor
              </Button>
              <Button variant="primary" onClick={(e) => { e.stopPropagation(); save(); }} disabled={busy || !name.trim() || !productName.trim()}>
                <Check className="size-3.5" /> {busy ? "Saqlanmoqda…" : "Saqlash"}
              </Button>
            </div>
          </div>
        </div>
      )}
      <button onClick={(e) => { e.stopPropagation(); setEditing(true); }}
              title="Tahrirlash"
              className="p-1.5 rounded-md bg-surface/80 border border-border hover:border-accent/60 hover:text-accent">
        <Pencil className="size-3.5" />
      </button>
      <button onClick={del} disabled={busy}
              title="O'chirish"
              className="p-1.5 rounded-md bg-surface/80 border border-border hover:border-danger/60 hover:text-danger">
        <Trash2 className="size-3.5" />
      </button>
    </>
  );
}


/** Group projects that share (name, product_name). Each group is one
 *  "product" the operator picks first; series live inside as siblings. */
function groupByProduct(projects: ProjectSummary[]) {
  const groups = new Map<string, { name: string; productName: string;
                                    projects: ProjectSummary[] }>();
  for (const p of projects) {
    const key = `${p.name}::${p.product_name}`;
    let g = groups.get(key);
    if (!g) {
      g = { name: p.name, productName: p.product_name, projects: [] };
      groups.set(key, g);
    }
    g.projects.push(p);
  }
  // stable order — newest project in each group first, groups by newest
  // project overall
  for (const g of groups.values()) {
    g.projects.sort((a, b) => b.id - a.id);
  }
  return Array.from(groups.values()).sort(
    (a, b) => b.projects[0].id - a.projects[0].id
  );
}


function Picker({ onOpen, onNew, onNewSeriesPick, onNewSeries, onHome }: {
  onOpen: (id: number) => void;
  onNew: () => void;
  onNewSeriesPick: () => void;
  onNewSeries: (name: string, productName: string) => void;
  onHome: () => void;
}) {
  const [projects, setProjects] = useState<ProjectSummary[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  // Which product group is currently expanded to show its series list.
  const [openKey, setOpenKey] = useState<string | null>(null);

  const load = () => {
    setErr(null);
    api.listProjects().then(setProjects).catch(e => setErr(String(e)));
  };
  useEffect(load, []);

  const groups = projects ? groupByProduct(projects) : [];

  return (
    <div className="mx-auto max-w-6xl px-6 py-10">
      <TopBar />
      <button onClick={onHome} className="text-muted hover:text-text inline-flex items-center gap-1 mb-4">
        <ArrowRight className="size-4 rotate-180" /> Bosh sahifa
      </button>
      <div className="mb-6 flex items-baseline justify-between gap-4 flex-wrap">
        <div>
          <div className="text-3xl font-extrabold tracking-tight text-accent">Agregatsiya loyihalari</div>
          <div className="text-muted text-sm mt-1">
            Mahsulotni tanlang → seriyani tanlang → skanerlashni boshlang
          </div>
        </div>
        <div className="flex items-center gap-2">
          <NewSeriesTopButton onClick={onNewSeriesPick} disabled={(projects?.length ?? 0) === 0} />
          <NewProjectButton onClick={onNew} />
        </div>
      </div>

      <Card>
        <CardHead title="Mahsulotlar"
                  right={<Badge tone="neutral">{groups.length}</Badge>} />
        {err && (
          <div className="rounded-lg border border-danger/40 bg-danger/10 p-3 text-sm text-danger">
            {err}
          </div>
        )}
        {!projects && !err && <div className="text-muted text-sm">Yuklanmoqda…</div>}
        {projects && projects.length === 0 && (
          <div className="text-muted text-sm py-6 text-center italic">
            Hali birorta loyiha yaratilmagan.
          </div>
        )}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {groups.map(g => {
            const key = `${g.name}::${g.productName}`;
            const isOpen = openKey === key;
            const submittedCount = g.projects.filter(p => p.status === "submitted").length;
            return (
              <ProductGroupRow key={key}
                               group={g}
                               isOpen={isOpen}
                               submittedCount={submittedCount}
                               onToggle={() => setOpenKey(isOpen ? null : key)}
                               onOpen={onOpen}
                               onAddSeries={() => onNewSeries(g.name, g.productName)}
                               onChanged={load} />
            );
          })}
        </div>
      </Card>
    </div>
  );
}


function TopBar() {
  const { variant } = useDesign();
  // In sidebar mode the shell already carries the user chip + switcher, so the
  // floating classic bar would just duplicate them.
  if (variant === "sidebar") return null;
  return (
    <div className="fixed top-3 right-3 z-40 flex items-center gap-2">
      <DesignSwitch compact />
      <UserChip />
    </div>
  );
}

function UserChip() {
  const { user, logout } = useAuth();
  const [theme, setTheme] = useState<"dark" | "light">(() =>
    (typeof document !== "undefined" && document.documentElement.classList.contains("light"))
      ? "light" : "dark");
  if (!user) return null;
  const admin = isAdmin(user);

  const toggleTheme = () => {
    const next = theme === "dark" ? "light" : "dark";
    const root = document.documentElement;
    root.classList.remove("dark", "light");
    root.classList.add(next);
    try { localStorage.setItem("mav2.theme", next); } catch { /* ignore */ }
    setTheme(next);
  };

  return (
    <div className="flex items-center gap-2 rounded-full border border-border bg-surface/80 backdrop-blur px-3 py-1.5 shadow-sm">
      {admin ? <Shield className="size-4 text-accent" /> : <HardHat className="size-4 text-warning" />}
      <div className="text-sm">
        <span className="font-semibold">{user.username}</span>
        <span className={"ml-2 text-xs px-1.5 py-0.5 rounded " +
          (admin ? "bg-accent/15 text-accent" : "bg-warning/15 text-warning")}>
          {admin ? "admin" : "operator"}
        </span>
      </div>
      <button onClick={toggleTheme}
              title={theme === "dark" ? "Yorug' rejim" : "Qorong'u rejim"}
              className="ml-1 text-muted hover:text-accent p-1 rounded hover:bg-accent/10">
        {theme === "dark" ? <Sun className="size-4" /> : <Moon className="size-4" />}
      </button>
      <button onClick={logout} title="Chiqish"
              className="text-muted hover:text-danger p-1 rounded hover:bg-danger/10">
        <LogOut className="size-4" />
      </button>
    </div>
  );
}

function NewProjectButton({ onClick }: { onClick: () => void }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="primary" size="lg" onClick={onClick}>
      <Plus className="size-4" /> Yangi loyiha
    </Button>
  );
}

/** Top-right "add a series to an existing product" button. Admin-only.
 *  Disabled when there is no existing loyiha yet — nothing to pick from. */
function NewSeriesTopButton({ onClick, disabled }: { onClick: () => void; disabled?: boolean }) {
  const { user } = useAuth();
  if (!isAdmin(user)) return null;
  return (
    <Button variant="outline" size="lg" onClick={onClick} disabled={disabled}
            title={disabled ? "Avval yangi loyiha yarating" : "Mavjud mahsulotga yangi seriya qo'shish"}>
      <Plus className="size-4" /> Yangi seriya qo'shish
    </Button>
  );
}

