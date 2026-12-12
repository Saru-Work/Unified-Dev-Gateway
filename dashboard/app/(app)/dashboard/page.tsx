import { ArrowRight, Check, Plus } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { CopyButton } from "@/app/copy-button";
import { ApiIcon } from "@/app/ui/api-icon";
import { PageHeader } from "@/app/ui/page-header";
import { listCatalog, splitDocsLink, type CatalogApi } from "@/lib/apis";
import { backend } from "@/lib/backend";
import { categoryKey } from "@/lib/categories";
import { formatDate } from "@/lib/format";
import { byPopularity, loadPopularity } from "@/lib/popularity";
import { requireUser } from "@/lib/session";
import type { Application, ApplicationKey, Subscription } from "@/lib/types";
import { gatewayUrl, insecureFlag } from "@/lib/urls";

export const metadata: Metadata = { title: "Overview · OpenGate" };

const PICKS = 5;
const RECENT = 5;

type AppUsage = { app: Application; subs: number; keys: number };
type Popularity = Awaited<ReturnType<typeof loadPopularity>>;

/**
 * Data is requested once, up front, as promises. Each section awaits only what it needs,
 * so the page header and fast sections render while slower ones are still loading.
 */
type OverviewData = {
  applications: Promise<Application[]>;
  usage: Promise<AppUsage[]>;
  catalog: Promise<CatalogApi[]>;
  popularity: Promise<Popularity>;
};

/** Subscriptions and keys per app; an app WSO2 can't answer for counts as having none. */
async function loadUsage(applications: Application[], token: string): Promise<AppUsage[]> {
  return Promise.all(
    applications.map(async (app) => {
      const id = encodeURIComponent(app.id);
      const [subs, keys] = await Promise.all([
        backend<{ subscriptions: Subscription[] }>(`/applications/${id}/subscriptions`, { token })
          .then((r) => r.subscriptions.length)
          .catch(() => 0),
        backend<{ keys: ApplicationKey[] }>(`/applications/${id}/keys`, { token })
          .then((r) => r.keys.length)
          .catch(() => 0),
      ]);
      return { app, subs, keys };
    }),
  );
}

/** One API from each category, so the picks show the range on offer. */
function featured(apis: CatalogApi[], count: number): CatalogApi[] {
  const seen = new Set<ReturnType<typeof categoryKey>>();
  const picks: CatalogApi[] = [];
  for (const api of apis) {
    const category = categoryKey(api.tags);
    if (seen.has(category)) continue;
    seen.add(category);
    picks.push(api);
  }
  for (const api of apis) if (picks.length < count && !picks.includes(api)) picks.push(api);
  return picks.slice(0, count);
}

/** Border rules for the stat grid: 2 columns on small screens, 4 on large. */
function statCellClass(i: number) {
  return (
    (i % 2 ? "border-l border-border " : "") +
    (i >= 2 ? "border-t border-border lg:border-t-0 " : "") +
    (i === 2 ? "lg:border-l" : "")
  );
}

/* ------------------------------------------------------------------ */
/* Skeleton pieces                                                     */
/* ------------------------------------------------------------------ */

function Bar({ className = "" }: { className?: string }) {
  return <div aria-hidden className={`rounded bg-surface motion-safe:animate-pulse ${className}`} />;
}

function Loading({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div role="status" aria-busy="true" className="contents">
      <span className="sr-only">{label}</span>
      {children}
    </div>
  );
}

function SectionHeadingSkeleton({ title }: { title?: string }) {
  return (
    <div className="flex items-baseline justify-between">
      {title ? <h2 className="display text-2xl">{title}</h2> : <Bar className="h-7 w-44" />}
      <Bar className="h-4 w-16" />
    </div>
  );
}

function RowsSkeleton({ rows, withIcon = false }: { rows: number; withIcon?: boolean }) {
  return (
    <ul className="flex flex-col border-t border-border">
      {Array.from({ length: rows }, (_, i) => (
        <li key={i} className="flex items-center gap-4 border-b border-border py-3">
          {withIcon && <Bar className="size-8 shrink-0 rounded-md" />}
          <span className="flex min-w-0 flex-1 flex-col gap-2">
            <Bar className="h-3.5 w-2/5" />
            {withIcon && <Bar className="h-3 w-4/5" />}
          </span>
          {!withIcon && <Bar className="h-3.5 w-16" />}
        </li>
      ))}
    </ul>
  );
}

function StatsSkeleton() {
  return (
    <Loading label="Loading numbers…">
      <section className="grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-4">
        {Array.from({ length: 4 }, (_, i) => (
          <div key={i} className={"flex flex-col gap-3 p-5 " + statCellClass(i)}>
            <Bar className="h-3 w-24" />
            <Bar className="h-12 w-16" />
          </div>
        ))}
      </section>
    </Loading>
  );
}

function StepsSkeleton() {
  return (
    <Loading label="Loading next steps…">
      <section className="flex min-w-0 flex-col gap-4">
        <SectionHeadingSkeleton title="Next steps" />
        <ol className="flex flex-col border-t border-border">
          {Array.from({ length: 4 }, (_, i) => (
            <li key={i} className="flex items-center gap-4 border-b border-border py-3">
              <Bar className="size-6 shrink-0 rounded-full" />
              <Bar className="h-3.5 flex-1" />
              <Bar className="h-3.5 w-16" />
            </li>
          ))}
        </ol>
      </section>
    </Loading>
  );
}

function CallingSkeleton() {
  return (
    <Loading label="Loading example request…">
      <section className="flex min-w-0 flex-col gap-4">
        <SectionHeadingSkeleton title="Calling an API" />
        <Bar className="h-4 w-full" />
        <Bar className="h-24 w-full rounded-md" />
        <Bar className="h-8 w-20 rounded-md" />
      </section>
    </Loading>
  );
}

function RecentSkeleton() {
  return (
    <Loading label="Loading applications…">
      <section className="flex min-w-0 flex-col gap-4">
        <SectionHeadingSkeleton title="Recent applications" />
        <RowsSkeleton rows={4} />
      </section>
    </Loading>
  );
}

function PicksSkeleton() {
  return (
    <Loading label="Loading APIs…">
      <section className="flex min-w-0 flex-col gap-4">
        {/* The title depends on the data (popular vs. featured), so it stays a placeholder. */}
        <SectionHeadingSkeleton />
        <RowsSkeleton rows={PICKS} withIcon />
      </section>
    </Loading>
  );
}

/* ------------------------------------------------------------------ */
/* Sections                                                            */
/* ------------------------------------------------------------------ */

async function Stats({ data }: { data: OverviewData }) {
  const [applications, usage, catalog] = await Promise.all([data.applications, data.usage, data.catalog]);
  const subscriptions = usage.reduce((n, u) => n + u.subs, 0);
  const appsWithKeys = usage.filter((u) => u.keys > 0).length;
  const stats = [
    { label: "Applications", value: applications.length, href: "/applications" },
    { label: "Subscriptions", value: subscriptions, href: "/applications" },
    { label: "Apps with keys", value: appsWithKeys, href: "/applications" },
    { label: "APIs in the catalog", value: catalog.length, href: "/apis" },
  ];

  return (
    <section aria-label="Numbers" className="grid grid-cols-2 overflow-hidden rounded-lg border border-border bg-card lg:grid-cols-4">
      {stats.map((s, i) => (
        <Link
          key={s.label}
          href={s.href}
          className={"flex flex-col gap-1 p-5 transition-colors hover:bg-surface/50 " + statCellClass(i)}
        >
          <span className="eyebrow">{s.label}</span>
          <span className="display text-5xl tabular-nums">{s.value}</span>
        </Link>
      ))}
    </section>
  );
}

async function NextSteps({ data }: { data: OverviewData }) {
  const [applications, usage] = await Promise.all([data.applications, data.usage]);
  const subscriptions = usage.reduce((n, u) => n + u.subs, 0);
  const appsWithKeys = usage.filter((u) => u.keys > 0).length;
  const firstApp = applications[0] ? `/applications/${applications[0].id}` : "/applications/new";

  const steps = [
    { done: applications.length > 0, title: "Create an application", href: "/applications/new", cta: "Create" },
    { done: subscriptions > 0, title: "Subscribe it to an API", href: "/apis", cta: "Browse APIs" },
    { done: appsWithKeys > 0, title: "Generate keys", href: firstApp, cta: "Open app" },
    { done: false, title: "Get an access token and call the API", href: "/docs#calling-an-api", cta: "How" },
  ];

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex items-baseline justify-between">
        <h2 className="display text-2xl">Next steps</h2>
        <span className="eyebrow">
          {steps.filter((s) => s.done).length}/{steps.length}
        </span>
      </div>
      <ol className="flex flex-col border-t border-border">
        {steps.map((step, i) => (
          <li key={step.title} className="flex items-center gap-4 border-b border-border py-3">
            <span
              className={
                "inline-flex size-6 shrink-0 items-center justify-center rounded-full border font-mono text-[11px] " +
                (step.done ? "border-success/40 bg-success/10 text-success" : "border-border-strong text-muted")
              }
            >
              {step.done ? <Check aria-label="Done" className="size-3.5" /> : i + 1}
            </span>
            <span className={`flex-1 text-sm ${step.done ? "text-muted line-through decoration-border-strong" : ""}`}>
              {step.title}
            </span>
            {!step.done && (
              <Link href={step.href} className="inline-flex items-center gap-1 text-sm text-accent hover:underline">
                {step.cta} <ArrowRight aria-hidden className="size-3.5" />
              </Link>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}

async function CallingAnApi({ data }: { data: OverviewData }) {
  const catalog = await data.catalog;
  const gateway = gatewayUrl(catalog.find((api) => api.gatewayOrigin)?.gatewayOrigin);
  const example = `curl${insecureFlag(gateway)} ${gateway}/catfacts/1.0.0/fact \\\n  -H 'Authorization: Bearer <access token>'`;

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex items-baseline justify-between">
        <h2 className="display text-2xl">Calling an API</h2>
        <Link href="/docs#calling-an-api" className="text-sm text-accent hover:underline">
          Read the guide
        </Link>
      </div>
      <p className="text-sm text-muted">
        Every API is reached through the WSO2 gateway, with an access token from one of your subscribed applications.
      </p>
      <pre className="code-block">{example}</pre>
      <div>
        <CopyButton value={example} />
      </div>
    </section>
  );
}

async function RecentApplications({ data }: { data: OverviewData }) {
  const usage = await data.usage;
  const recent = usage.slice(0, RECENT);

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex items-baseline justify-between">
        <h2 className="display text-2xl">Recent applications</h2>
        <Link href="/applications" className="text-sm text-accent hover:underline">
          All applications
        </Link>
      </div>
      {recent.length === 0 ? (
        <div className="flex flex-col items-start gap-3 border-t border-border pt-4">
          <p className="text-sm text-muted">You haven&apos;t created an application yet.</p>
          <Link href="/applications/new" className="button-primary">
            <Plus aria-hidden className="size-4" /> New application
          </Link>
        </div>
      ) : (
        <ul className="flex flex-col border-t border-border">
          {recent.map(({ app, subs }) => (
            <li key={app.id}>
              <Link href={`/applications/${app.id}`} className="group flex items-baseline gap-4 border-b border-border py-3">
                <span className="min-w-0 flex-1 truncate text-sm font-medium group-hover:text-accent">{app.name}</span>
                <span className="font-mono text-xs text-muted">
                  {subs} sub{subs === 1 ? "" : "s"}
                </span>
                <span className="hidden font-mono text-xs text-muted sm:inline">{formatDate(app.createdAt).split(",")[0]}</span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

async function CatalogPicks({ data }: { data: OverviewData }) {
  const [catalog, popularity] = await Promise.all([data.catalog, data.popularity]);
  // What people actually use, once there are enough such APIs to fill the list.
  const used = byPopularity(
    catalog.filter((api) => popularity.has(api.id)),
    popularity,
  );
  const showPopular = used.length >= PICKS;
  const picks = showPopular ? used.slice(0, PICKS) : featured(catalog, PICKS);

  return (
    <section className="flex min-w-0 flex-col gap-4">
      <div className="flex items-baseline justify-between">
        <h2 className="display text-2xl">{showPopular ? "Most used APIs" : "From the catalog"}</h2>
        <Link href="/apis" className="text-sm text-accent hover:underline">
          All {catalog.length} APIs
        </Link>
      </div>
      <ul className="flex flex-col border-t border-border">
        {picks.map((api) => (
          <li key={api.id}>
            <Link href={`/apis/${api.id}`} className="group flex items-center gap-3 border-b border-border py-3">
              <ApiIcon tags={api.tags} size="sm" />
              <span className="flex min-w-0 flex-col">
                <span className="text-sm font-medium group-hover:text-accent">{api.name}</span>
                <span className="truncate text-xs text-muted">{splitDocsLink(api.description).text}</span>
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ------------------------------------------------------------------ */
/* Page                                                                */
/* ------------------------------------------------------------------ */

export default async function OverviewPage() {
  const { token } = await requireUser();

  // Start every request now; sections below await them independently.
  const applications = backend<{ applications: Application[] }>("/applications", { token }).then((r) => r.applications);
  const data: OverviewData = {
    applications,
    usage: applications.then((apps) => loadUsage(apps, token)),
    catalog: listCatalog().catch(() => [] as CatalogApi[]),
    popularity: loadPopularity(),
  };

  return (
    <>
      <PageHeader
        eyebrow="Overview"
        title="Your workspace"
        description="Where your applications stand, and what to do next."
        actions={
          <>
            <Link href="/usage" className="button-secondary">
              View usage
            </Link>
            <Link href="/apis" className="button-secondary">
              Browse APIs
            </Link>
          </>
        }
      />

      <Suspense fallback={<StatsSkeleton />}>
        <Stats data={data} />
      </Suspense>

      <div className="grid gap-10 lg:grid-cols-[1fr_1fr]">
        <Suspense fallback={<StepsSkeleton />}>
          <NextSteps data={data} />
        </Suspense>
        <Suspense fallback={<CallingSkeleton />}>
          <CallingAnApi data={data} />
        </Suspense>
      </div>

      <div className="grid gap-10 lg:grid-cols-[1fr_1fr]">
        <Suspense fallback={<RecentSkeleton />}>
          <RecentApplications data={data} />
        </Suspense>
        <Suspense fallback={<PicksSkeleton />}>
          <CatalogPicks data={data} />
        </Suspense>
      </div>
    </>
  );
}