import type { LucideIcon } from "lucide-react"
import { CircleAlert, CircleCheck } from "lucide-react"
import type { ReactNode } from "react"
import { cn } from "@/lib/utils"

// Building blocks of the dashboard look; see .agents/skills/designing-yt4l-ui.

export function PageHeader({
  title,
  description,
  children,
}: {
  title: string
  description: ReactNode
  children?: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-3">
      <div className="min-w-0">
        <h1 className="text-xl font-medium">{title}</h1>
        <p className="text-sm text-muted-foreground">{description}</p>
      </div>
      {children}
    </div>
  )
}

const TILES = {
  neutral: "bg-muted text-muted-foreground",
  info: "bg-info/10 text-info",
  success: "bg-success/10 text-success",
  warning: "bg-warning/10 text-warning",
  destructive: "bg-destructive/10 text-destructive",
} as const

export function IconTile({
  icon: Icon,
  tone = "neutral",
  className,
}: {
  icon: LucideIcon
  tone?: keyof typeof TILES
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cn("grid size-8 shrink-0 place-items-center rounded-lg", TILES[tone])}
    >
      <Icon className={cn("size-4", className)} />
    </span>
  )
}

const DOTS = {
  neutral: "bg-muted-foreground",
  success: "bg-success",
  warning: "bg-warning",
  destructive: "bg-destructive",
  info: "bg-info",
} as const

export function StatusPill({ tone, children }: { tone: keyof typeof DOTS; children: ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full bg-muted px-2 py-0.5 text-xs whitespace-nowrap">
      <span className={cn("size-1.5 rounded-full", DOTS[tone])} />
      {children}
    </span>
  )
}

// A result line under the top bar or a card header: success or failure of the last action.
export function Notice({ ok = true, children }: { ok?: boolean; children: ReactNode }) {
  return (
    <div
      role={ok ? "status" : "alert"}
      className="flex items-start gap-2 rounded-lg border bg-muted/40 px-3 py-2 text-sm"
    >
      {ok ? (
        <CircleCheck className="mt-0.5 size-4 shrink-0 text-success" />
      ) : (
        <CircleAlert className="mt-0.5 size-4 shrink-0 text-destructive" />
      )}
      <span className="min-w-0">{children}</span>
    </div>
  )
}

// Card header row: title and muted subtitle on the left, actions on the right.
export function CardHead({
  title,
  description,
  children,
  id,
}: {
  title: ReactNode
  description?: ReactNode
  children?: ReactNode
  id?: string
}) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
      <div className="min-w-0">
        <h2 id={id} className="text-sm font-medium">
          {title}
        </h2>
        {description && <p className="text-sm text-muted-foreground">{description}</p>}
      </div>
      {children && <div className="flex flex-wrap items-center gap-2">{children}</div>}
    </div>
  )
}

export const headCell =
  "h-9 font-mono text-[11px] font-normal tracking-wide text-muted-foreground uppercase"

export const sectionLabel =
  "border-t bg-muted/40 px-5 py-2 font-mono text-[11px] tracking-wide text-muted-foreground uppercase"

export const day = (value: string | number) =>
  new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
