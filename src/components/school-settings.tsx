import { useEffect, useState } from "react"
import { Copy, KeyRound, Plus, TriangleAlert, Users } from "lucide-react"
import { Button } from "./ui/button"
import { Card } from "./ui/card"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import { NativeSelect } from "./ui/native-select"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "./ui/table"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog"
import { CardHead, IconTile, Notice, StatusPill, day, headCell, sectionLabel } from "./dashboard"
import { cn } from "@/lib/utils"
import { api } from "@/lib/api"

interface Group {
  groupId: string
  label: string
  teamId: string | null
  teamName: string | null
  role: "viewer" | "editor" | null
  members: number
}
interface Settings {
  name: string
  tenantId: string
  clientId: string | null
  redirectUri: string
  secrets: { id: string; last4: string; expiresAt: string | null; addedAt: number }[]
  groups: Group[]
  teams: { id: string; name: string }[]
  scim: {
    url: string
    tokens: { id: string; label: string; createdAt: number; lastUsedAt: number | null }[]
    keepName: boolean
    keepEmail: boolean
    ignored: string[]
    users: number
    groups: number
  }
}
const write = (method: string, data?: unknown) => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: data === undefined ? undefined : JSON.stringify(data),
})
const people = (n: number) => `${n} ${n === 1 ? "member" : "members"}`

export function SchoolSettings() {
  const [settings, setSettings] = useState<Settings | null>(null)
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  // One thing is open for editing at a time: a group's link, a new secret, or a pasted group.
  const [open, setOpen] = useState<string | null>(null)
  const [draft, setDraft] = useState({ label: "", team: "new", role: "viewer" })
  const [secret, setSecret] = useState("")
  const [expiresAt, setExpiresAt] = useState("")
  const [pasted, setPasted] = useState("")
  const [label, setLabel] = useState("")
  // A new SCIM token is shown once, until the admin dismisses it.
  const [issued, setIssued] = useState("")

  const load = () => api<Settings>("/api/school").then(setSettings)
  useEffect(() => {
    void load().catch((e: Error) => setError(e.message))
  }, [])
  async function run(action: () => Promise<unknown>, done: string) {
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await action()
      await load()
      setOpen(null)
      setNotice(done)
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  if (!settings) return error ? <Notice ok={false}>{error}</Notice> : null
  const edit = (g: Group) => {
    setDraft({ label: g.label, team: g.teamId ?? "new", role: g.role ?? "viewer" })
    setOpen(g.groupId)
    setNotice("")
  }
  const unnamed = settings.groups.some((g) => !g.label)
  const scim = settings.scim

  // Revoking a SCIM token and removing an old client secret both confirm first.
  const revoking = scim.tokens.find((t) => open === `revoke:${t.id}`)
  const removing = settings.secrets.find((x) => open === `remove:${x.id}`)
  const confirming = revoking
    ? {
        title: `Revoke ${revoking.label}?`,
        description: "Entra can't provision with this token any more.",
        label: "Revoke",
        action: () => api(`/api/school/scim/tokens/${revoking.id}`, write("DELETE")),
        done: `Revoked ${revoking.label}. Entra can't provision with it any more.`,
      }
    : removing
      ? {
          title: `Remove secret …${removing.last4}?`,
          description: "yt4l stops using this older secret straight away. Delete it in Entra too.",
          label: "Remove secret",
          action: () => api(`/api/school/secrets/${removing.id}`, write("DELETE")),
          done: `Removed …${removing.last4}. Delete it in Entra too.`,
        }
      : null
  const ask = (key: string) => {
    setError("")
    setOpen(key)
  }

  return (
    <section aria-labelledby="school-heading" className="flex flex-col gap-6">
      <div className="min-w-0">
        <h1 id="school-heading" className="text-xl font-medium">
          School settings
        </h1>
        <p className="text-sm text-muted-foreground">
          How {settings.name} signs in, and which Entra groups fill which teams.
        </p>
      </div>
      {error && !confirming && <Notice ok={false}>{error}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      <fieldset disabled={busy} className="flex min-w-0 flex-col gap-6">
        <Card className="gap-0 py-0">
          <CardHead
            title="Groups"
            description="Members of a linked group join its team when they sign in."
          >
            {unnamed && (
              <Button
                variant="outline"
                size="sm"
                disabled={open !== null}
                onClick={() =>
                  void run(async () => {
                    const { url } = await api<{ url: string }>(
                      "/api/school/consent",
                      write("POST", {}),
                    )
                    window.location.assign(url)
                  }, "Opening Microsoft…")
                }
              >
                Show names from Entra
              </Button>
            )}
            {open !== "paste" && (
              <Button
                variant="outline"
                size="sm"
                disabled={open !== null}
                onClick={() => setOpen("paste")}
              >
                <Plus data-icon="inline-start" />
                Add group by ID
              </Button>
            )}
          </CardHead>
          {open === "paste" && (
            <form
              className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-4 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  await api(`/api/school/groups/${pasted.trim()}`, write("PUT", {}))
                  setPasted("")
                }, "Added the group.")
              }}
            >
              <div className="flex flex-col gap-2 sm:flex-1">
                <Label htmlFor="group-id">Group object ID</Label>
                <Input
                  id="group-id"
                  value={pasted}
                  onChange={(e) => setPasted(e.target.value)}
                  className="bg-background font-mono"
                />
              </div>
              <div className="flex gap-2">
                <Button type="submit" variant="outline" disabled={!pasted.trim()}>
                  Add
                </Button>
                <Button type="button" variant="ghost" onClick={() => setOpen(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {settings.groups.length === 0 ? (
            <p className="border-t px-5 py-4 text-sm text-muted-foreground">
              No groups yet. They appear when an assigned member signs in.
            </p>
          ) : (
            <>
              <div className={cn(sectionLabel, "grid grid-cols-[1fr_auto] gap-4")}>
                <span>Group</span>
                <span className="hidden sm:block">Team</span>
              </div>
              <ul className="divide-y border-t">
                {settings.groups.map((g) =>
                  open === g.groupId ? (
                    <li key={g.groupId} className="flex flex-col gap-3 bg-muted/40 px-5 py-4">
                      <p className="text-sm font-medium">
                        {g.label || <span className="font-mono text-xs">{g.groupId}</span>}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {!g.label && (
                          <div className="flex flex-col gap-2">
                            <Label htmlFor={`label-${g.groupId}`}>Group name</Label>
                            <Input
                              id={`label-${g.groupId}`}
                              value={draft.label}
                              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                              className="bg-background"
                            />
                          </div>
                        )}
                        <div className="flex flex-col gap-2">
                          <Label htmlFor={`team-${g.groupId}`}>Team</Label>
                          <NativeSelect
                            id={`team-${g.groupId}`}
                            className="w-full bg-background"
                            value={draft.team}
                            onChange={(e) => setDraft({ ...draft, team: e.target.value })}
                          >
                            <option value="new">
                              New team{draft.label.trim() ? `: ${draft.label.trim()}` : ""}
                            </option>
                            {settings.teams.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </div>
                        <div className="flex flex-col gap-2">
                          <Label htmlFor={`role-${g.groupId}`}>Members can</Label>
                          <NativeSelect
                            id={`role-${g.groupId}`}
                            className="w-full bg-background"
                            value={draft.role}
                            onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                          >
                            <option value="viewer">View</option>
                            <option value="editor">Edit playlists</option>
                          </NativeSelect>
                        </div>
                      </div>
                      <div className="flex gap-2">
                        <Button
                          disabled={draft.team === "new" && !draft.label.trim()}
                          onClick={() =>
                            void run(
                              () =>
                                api(
                                  `/api/school/groups/${g.groupId}`,
                                  write("PUT", {
                                    ...(g.label ? {} : { label: draft.label }),
                                    role: draft.role,
                                    ...(draft.team === "new"
                                      ? { teamName: draft.label.trim() }
                                      : { teamId: draft.team }),
                                  }),
                                ),
                              `Linked ${draft.label || "the group"}.`,
                            )
                          }
                        >
                          Save
                        </Button>
                        <Button variant="outline" onClick={() => setOpen(null)}>
                          Cancel
                        </Button>
                        {g.teamId && (
                          <Button
                            variant="outline"
                            className="ml-auto"
                            onClick={() =>
                              void run(
                                () =>
                                  api(
                                    `/api/school/groups/${g.groupId}`,
                                    write("PUT", { unlink: true }),
                                  ),
                                `Unlinked. The ${g.teamName} team and its playlists stay.`,
                              )
                            }
                          >
                            Unlink
                          </Button>
                        )}
                      </div>
                    </li>
                  ) : (
                    <li key={g.groupId} className="flex items-center gap-4 px-5 py-3">
                      <IconTile icon={Users} />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          {g.label || (
                            <span className="font-mono text-xs break-all">{g.groupId}</span>
                          )}
                        </p>
                        <p className="text-sm text-muted-foreground">{people(g.members)}</p>
                      </div>
                      <div className="hidden flex-col items-end gap-1 text-right sm:flex">
                        {g.teamName ? (
                          <>
                            <span className="text-sm">{g.teamName}</span>
                            <span className="text-xs text-muted-foreground">
                              {g.role === "editor" ? "Can edit playlists" : "Can view"}
                            </span>
                          </>
                        ) : (
                          <StatusPill tone="warning">Not linked</StatusPill>
                        )}
                      </div>
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={open !== null}
                        onClick={() => edit(g)}
                      >
                        {g.teamId ? "Edit" : "Link"}
                      </Button>
                    </li>
                  ),
                )}
              </ul>
            </>
          )}
        </Card>

        <Card className="gap-0 py-0">
          <CardHead
            title="Microsoft Entra"
            description="The app registration staff sign in through."
          >
            {open !== "secret" && (
              <Button
                variant="outline"
                size="sm"
                disabled={open !== null}
                onClick={() => setOpen("secret")}
              >
                <KeyRound data-icon="inline-start" />
                Add secret
              </Button>
            )}
          </CardHead>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 gap-y-2 border-t px-5 py-4 text-sm">
            <dt className="text-muted-foreground">Tenant ID</dt>
            <dd className="font-mono text-xs leading-5 break-all">{settings.tenantId}</dd>
            <dt className="text-muted-foreground">Client ID</dt>
            <dd className="font-mono text-xs leading-5 break-all">{settings.clientId}</dd>
            <dt className="text-muted-foreground">Redirect URI</dt>
            <dd className="font-mono text-xs leading-5 break-all">{settings.redirectUri}</dd>
          </dl>
          <div className={sectionLabel}>Client secrets</div>
          <ul className="divide-y border-t">
            {settings.secrets.map((s, index) => (
              <li key={s.id} className="flex items-center gap-4 px-5 py-3">
                <IconTile icon={KeyRound} />
                <div className="min-w-0 flex-1">
                  <p className="font-mono text-sm">…{s.last4}</p>
                  <p className="font-mono text-xs text-muted-foreground">
                    {s.expiresAt ? `Expires ${day(s.expiresAt)}` : "Expiry not recorded"}
                  </p>
                </div>
                {index === 0 ? (
                  <StatusPill tone="success">In use</StatusPill>
                ) : (
                  <Button
                    variant="outline"
                    size="sm"
                    disabled={open !== null}
                    onClick={() => ask(`remove:${s.id}`)}
                  >
                    Remove
                  </Button>
                )}
              </li>
            ))}
          </ul>
          {open === "secret" && (
            <form
              className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-4 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  await api("/api/school/secrets", write("POST", { secret, expiresAt }))
                  setSecret("")
                  setExpiresAt("")
                }, "Microsoft accepted the new secret. Remove the old one once it's deleted in Entra.")
              }}
            >
              <div className="flex flex-col gap-2 sm:flex-1">
                <Label htmlFor="secret-value">Secret value, not the secret ID</Label>
                <Input
                  id="secret-value"
                  type="password"
                  autoComplete="off"
                  value={secret}
                  onChange={(e) => setSecret(e.target.value)}
                  className="bg-background"
                />
              </div>
              <div className="flex flex-col gap-2">
                <Label htmlFor="secret-expires">Expires</Label>
                <Input
                  id="secret-expires"
                  type="date"
                  value={expiresAt}
                  onChange={(e) => setExpiresAt(e.target.value)}
                  className="bg-background"
                />
              </div>
              <div className="flex gap-2">
                <Button type="submit" variant="outline" disabled={!secret.trim()}>
                  Check and add
                </Button>
                <Button type="button" variant="ghost" onClick={() => setOpen(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
        </Card>

        <Card className="gap-0 py-0">
          <CardHead
            title="Provisioning (SCIM)"
            description="Optional. Entra sends assigned staff and groups about every 40 minutes, so teams fill before people sign in and turned-off accounts lose access."
          >
            {open !== "token" && scim.tokens.length < 2 && (
              <Button
                variant="outline"
                size="sm"
                disabled={open !== null}
                onClick={() => setOpen("token")}
              >
                <Plus data-icon="inline-start" />
                {scim.tokens.length ? "Create a second token to rotate" : "Create token"}
              </Button>
            )}
          </CardHead>
          <div className="grid grid-cols-2 divide-x border-t">
            <div className="flex flex-col gap-1 p-5">
              <span className="text-sm text-muted-foreground">People</span>
              <span className="text-3xl font-medium tabular-nums">{scim.users}</span>
            </div>
            <div className="flex flex-col gap-1 p-5">
              <span className="text-sm text-muted-foreground">Groups</span>
              <span className="text-3xl font-medium tabular-nums">{scim.groups}</span>
            </div>
          </div>
          <dl className="grid grid-cols-[max-content_1fr] gap-x-6 border-t px-5 py-4 text-sm">
            <dt className="text-muted-foreground">Tenant URL</dt>
            <dd className="font-mono text-xs leading-5 break-all">{scim.url}</dd>
          </dl>
          {issued && (
            <div role="status" className="flex flex-col gap-2 border-t bg-muted/40 px-5 py-4">
              <p className="text-sm">
                Paste this into Entra&apos;s secret token now. yt4l keeps only a hash and can&apos;t
                show it again.
              </p>
              <code className="block rounded-md border bg-background px-2 py-1.5 font-mono text-xs break-all">
                {issued}
              </code>
              <div className="flex gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => void navigator.clipboard.writeText(issued)}
                >
                  <Copy data-icon="inline-start" />
                  Copy
                </Button>
                <Button variant="ghost" size="sm" onClick={() => setIssued("")}>
                  Done
                </Button>
              </div>
            </div>
          )}
          {open === "token" && (
            <form
              className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-4 sm:flex-row sm:items-end"
              onSubmit={(e) => {
                e.preventDefault()
                void run(async () => {
                  const { token } = await api<{ token: string }>(
                    "/api/school/scim/tokens",
                    write("POST", { label }),
                  )
                  setIssued(token)
                  setLabel("")
                }, "Created a token.")
              }}
            >
              <div className="flex flex-col gap-2 sm:flex-1">
                <Label htmlFor="token-name">Token name, such as where it&apos;s used</Label>
                <Input
                  id="token-name"
                  maxLength={60}
                  value={label}
                  onChange={(e) => setLabel(e.target.value)}
                  className="bg-background"
                />
              </div>
              <div className="flex gap-2">
                <Button type="submit" variant="outline">
                  Create
                </Button>
                <Button type="button" variant="ghost" onClick={() => setOpen(null)}>
                  Cancel
                </Button>
              </div>
            </form>
          )}
          {scim.tokens.length > 0 && (
            <>
              <div className={sectionLabel}>Tokens</div>
              <ul className="divide-y border-t">
                {scim.tokens.map((t) => (
                  <li key={t.id} className="flex items-center gap-4 px-5 py-3">
                    <IconTile icon={KeyRound} />
                    <div className="min-w-0 flex-1">
                      <p className="text-sm">{t.label}</p>
                      <p className="font-mono text-xs text-muted-foreground">
                        Created {day(t.createdAt)} ·{" "}
                        {t.lastUsedAt ? `last used ${day(t.lastUsedAt)}` : "not used yet"}
                      </p>
                    </div>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={open !== null}
                      onClick={() => ask(`revoke:${t.id}`)}
                    >
                      Revoke
                    </Button>
                  </li>
                ))}
              </ul>
              {scim.tokens.length >= 2 && (
                <p className="border-t px-5 py-3 text-sm text-muted-foreground">
                  Two tokens are active. Revoke the old one once Entra uses the new one.
                </p>
              )}
            </>
          )}

          <Table>
            <TableHeader className="border-t bg-muted/40">
              <TableRow className="hover:bg-transparent">
                <TableHead className={cn(headCell, "pl-5 whitespace-normal")}>yt4l keeps</TableHead>
                <TableHead className={cn(headCell, "whitespace-normal")}>From Entra</TableHead>
                <TableHead className={cn(headCell, "pr-5 text-right whitespace-normal")}>
                  Kept
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(
                [
                  ["externalId", "objectId"],
                  ["userName", "userPrincipalName"],
                  ["active", "Switch([IsSoftDeleted], …)"],
                  ["displayName", "displayName", "keepName"],
                  ['emails[type eq "work"].value', "mail", "keepEmail"],
                ] as const
              ).map(([attribute, source, setting]) => (
                <TableRow key={attribute} className="h-11">
                  <TableCell className="pl-5 font-mono text-xs whitespace-normal break-all">
                    {attribute}
                  </TableCell>
                  <TableCell className="font-mono text-xs whitespace-normal break-all">
                    {source}
                  </TableCell>
                  <TableCell className="pr-5 text-right">
                    {setting ? (
                      <label className="inline-flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          className="size-4 accent-foreground"
                          checked={scim[setting]}
                          disabled={open !== null}
                          onChange={(e) =>
                            void run(
                              () =>
                                api(
                                  "/api/school/scim",
                                  write("PUT", { [setting]: e.target.checked }),
                                ),
                              "Saved. This applies to the next changes Entra sends.",
                            )
                          }
                        />
                        {scim[setting] ? "Kept" : "Dropped"}
                      </label>
                    ) : (
                      <StatusPill tone="neutral">Required</StatusPill>
                    )}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
          {scim.ignored.length > 0 && (
            <div className="flex flex-col gap-2 border-t bg-muted/40 px-5 py-3 text-sm sm:flex-row sm:items-center">
              <TriangleAlert className="hidden size-4 shrink-0 text-warning sm:block" />
              <p className="flex-1">
                Entra also sends{" "}
                <span className="font-mono text-xs">{scim.ignored.join(", ")}</span>. yt4l drops
                them; delete those mappings in Entra.
              </p>
              <Button
                variant="outline"
                size="sm"
                disabled={open !== null}
                onClick={() =>
                  void run(
                    () => api("/api/school/scim", write("PUT", { clearIgnored: true })),
                    "Cleared. Attributes Entra still sends will show again.",
                  )
                }
              >
                Clear list
              </Button>
            </div>
          )}
        </Card>
      </fieldset>

      <AlertDialog
        open={Boolean(confirming)}
        onOpenChange={(next) => {
          if (!next && !busy) setOpen(null)
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{confirming?.title}</AlertDialogTitle>
            <AlertDialogDescription>{confirming?.description}</AlertDialogDescription>
          </AlertDialogHeader>
          {/* The page behind a modal is hidden from assistive technology. */}
          {error && <Notice ok={false}>{error}</Notice>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>Cancel</AlertDialogCancel>
            <Button
              variant="destructive"
              disabled={busy}
              onClick={() => confirming && void run(confirming.action, confirming.done)}
            >
              {confirming?.label}
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </section>
  )
}
