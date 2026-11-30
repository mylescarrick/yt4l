import { useEffect, useState } from "react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { NativeSelect } from "./ui/native-select"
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
const day = (value: string | number) =>
  new Date(value).toLocaleDateString(undefined, { day: "numeric", month: "short", year: "numeric" })
const people = (n: number) => `${n} ${n === 1 ? "member" : "members"}`
const field = "flex flex-col gap-1 text-[13px] text-muted-foreground"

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
  if (!settings)
    return error ? (
      <p role="alert" className="mb-6 text-sm text-destructive">
        {error}
      </p>
    ) : null
  const edit = (g: Group) => {
    setDraft({ label: g.label, team: g.teamId ?? "new", role: g.role ?? "viewer" })
    setOpen(g.groupId)
    setNotice("")
  }
  const unnamed = settings.groups.some((g) => !g.label)
  const scim = settings.scim

  return (
    <section aria-labelledby="school-heading" className="collections-panel rounded-lg border">
      <details>
        <summary id="school-heading" className="cursor-pointer text-base font-medium">
          school settings · <span className="keep-case">{settings.name}</span>
        </summary>
        {error && (
          <p role="alert" className="mt-4 text-sm text-destructive">
            {error}
          </p>
        )}
        {notice && (
          <p role="status" className="mt-4 text-sm">
            {notice}
          </p>
        )}
        <fieldset disabled={busy} className="mt-6 min-w-0 space-y-8">
          <div className="space-y-3">
            <h3 className="font-medium">groups</h3>
            <p className="text-sm text-muted-foreground">
              Members of a linked group join its team when they sign in.
            </p>
            {settings.groups.length === 0 ? (
              <p className="text-sm">
                no groups yet. they appear when an assigned member signs in.
              </p>
            ) : (
              <ul className="divide-y border-y">
                {settings.groups.map((g) =>
                  open === g.groupId ? (
                    <li key={g.groupId} className="space-y-3 py-4">
                      <p className="text-sm font-medium">
                        {g.label ? (
                          <span className="keep-case">{g.label}</span>
                        ) : (
                          <span className="font-mono text-xs">{g.groupId}</span>
                        )}
                      </p>
                      <div className="grid gap-3 sm:grid-cols-3">
                        {!g.label && (
                          <label className={field}>
                            group name
                            <Input
                              value={draft.label}
                              onChange={(e) => setDraft({ ...draft, label: e.target.value })}
                              className="keep-case"
                            />
                          </label>
                        )}
                        <label className={field}>
                          team
                          <NativeSelect
                            value={draft.team}
                            onChange={(e) => setDraft({ ...draft, team: e.target.value })}
                          >
                            <option value="new">
                              new team{draft.label.trim() ? `: ${draft.label.trim()}` : ""}
                            </option>
                            {settings.teams.map((t) => (
                              <option key={t.id} value={t.id}>
                                {t.name}
                              </option>
                            ))}
                          </NativeSelect>
                        </label>
                        <label className={field}>
                          members can
                          <NativeSelect
                            value={draft.role}
                            onChange={(e) => setDraft({ ...draft, role: e.target.value })}
                          >
                            <option value="viewer">view</option>
                            <option value="editor">edit playlists</option>
                          </NativeSelect>
                        </label>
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
                          save
                        </Button>
                        <Button variant="outline" onClick={() => setOpen(null)}>
                          cancel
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
                            unlink
                          </Button>
                        )}
                      </div>
                    </li>
                  ) : (
                    <li key={g.groupId} className="flex items-center gap-4 py-3">
                      <div className="min-w-0 flex-1">
                        <p className="text-sm">
                          {g.label ? (
                            <span className="keep-case">{g.label}</span>
                          ) : (
                            <span className="font-mono text-xs break-all">{g.groupId}</span>
                          )}
                        </p>
                        <p className="text-[13px] text-muted-foreground">
                          {g.teamName ? (
                            <>
                              <span className="keep-case">{g.teamName}</span> ·{" "}
                              {g.role === "editor" ? "can edit playlists" : "can view"}
                            </>
                          ) : (
                            "not linked"
                          )}{" "}
                          · {people(g.members)}
                        </p>
                      </div>
                      <Button variant="outline" disabled={open !== null} onClick={() => edit(g)}>
                        {g.teamId ? "edit" : "link"}
                      </Button>
                    </li>
                  ),
                )}
              </ul>
            )}
            <div className="flex flex-wrap items-center gap-2">
              {unnamed && (
                <Button
                  variant="outline"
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
                  <span>
                    show names from <span className="keep-case">Entra</span>
                  </span>
                </Button>
              )}
              {open !== "paste" && (
                <Button variant="outline" disabled={open !== null} onClick={() => setOpen("paste")}>
                  <span>
                    add group by <span className="keep-case">ID</span>
                  </span>
                </Button>
              )}
            </div>
            {open === "paste" && (
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(async () => {
                    await api(`/api/school/groups/${pasted.trim()}`, write("PUT", {}))
                    setPasted("")
                  }, "Added the group.")
                }}
              >
                <label className={`${field} sm:flex-1`}>
                  <span>
                    group object <span className="keep-case">ID</span>
                  </span>
                  <Input
                    value={pasted}
                    onChange={(e) => setPasted(e.target.value)}
                    className="font-mono"
                  />
                </label>
                <Button type="submit" disabled={!pasted.trim()}>
                  add
                </Button>
                <Button type="button" variant="outline" onClick={() => setOpen(null)}>
                  cancel
                </Button>
              </form>
            )}
          </div>

          <div className="space-y-3">
            <h3 className="font-medium">microsoft entra</h3>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[13px]">
              <dt className="text-muted-foreground">tenant ID</dt>
              <dd className="break-all font-mono text-xs leading-5">{settings.tenantId}</dd>
              <dt className="text-muted-foreground">client ID</dt>
              <dd className="break-all font-mono text-xs leading-5">{settings.clientId}</dd>
              <dt className="text-muted-foreground">redirect URI</dt>
              <dd className="break-all font-mono text-xs leading-5">{settings.redirectUri}</dd>
            </dl>
            <ul className="divide-y border-y">
              {settings.secrets.map((s, index) => (
                <li key={s.id} className="flex items-center gap-4 py-3">
                  <div className="flex-1">
                    <p className="text-sm">
                      secret <span className="font-mono text-xs">…{s.last4}</span>
                      {index === 0 ? " · in use" : ""}
                    </p>
                    <p className="text-[13px] text-muted-foreground">
                      {s.expiresAt ? `expires ${day(s.expiresAt)}` : "expiry not recorded"}
                    </p>
                  </div>
                  {index > 0 && (
                    <Button
                      variant="outline"
                      disabled={open !== null}
                      onClick={() =>
                        void run(
                          () => api(`/api/school/secrets/${s.id}`, write("DELETE")),
                          `Removed …${s.last4}. Delete it in Entra too.`,
                        )
                      }
                    >
                      remove
                    </Button>
                  )}
                </li>
              ))}
            </ul>
            {open === "secret" ? (
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(async () => {
                    await api("/api/school/secrets", write("POST", { secret, expiresAt }))
                    setSecret("")
                    setExpiresAt("")
                  }, "Microsoft accepted the new secret. Remove the old one once it's deleted in Entra.")
                }}
              >
                <label className={`${field} sm:flex-1`}>
                  <span>
                    secret value, not the secret <span className="keep-case">ID</span>
                  </span>
                  <Input
                    type="password"
                    autoComplete="off"
                    value={secret}
                    onChange={(e) => setSecret(e.target.value)}
                  />
                </label>
                <label className={field}>
                  expires
                  <Input
                    type="date"
                    value={expiresAt}
                    onChange={(e) => setExpiresAt(e.target.value)}
                  />
                </label>
                <Button type="submit" disabled={!secret.trim()}>
                  check and add
                </Button>
                <Button type="button" variant="outline" onClick={() => setOpen(null)}>
                  cancel
                </Button>
              </form>
            ) : (
              <Button variant="outline" disabled={open !== null} onClick={() => setOpen("secret")}>
                add secret
              </Button>
            )}
          </div>

          <div className="space-y-3">
            <h3 className="font-medium">
              provisioning <span className="keep-case">(SCIM)</span>
            </h3>
            <p className="text-sm text-muted-foreground">
              Optional. Entra sends assigned staff and groups about every 40 minutes, so teams fill
              before people sign in and turned-off accounts lose access.
            </p>
            <dl className="grid grid-cols-[max-content_1fr] gap-x-4 gap-y-1 text-[13px]">
              <dt className="text-muted-foreground">tenant URL</dt>
              <dd className="break-all font-mono text-xs leading-5">{scim.url}</dd>
              <dt className="text-muted-foreground">provisioned</dt>
              <dd>
                {scim.users} {scim.users === 1 ? "person" : "people"} · {scim.groups}{" "}
                {scim.groups === 1 ? "group" : "groups"}
              </dd>
            </dl>
            {issued && (
              <div role="status" className="space-y-2 rounded-lg border bg-background p-3">
                <p className="text-sm">
                  Paste this into Entra&apos;s secret token now. yt4l keeps only a hash and
                  can&apos;t show it again.
                </p>
                <code className="block break-all font-mono text-xs">{issued}</code>
                <div className="flex gap-2">
                  <Button onClick={() => void navigator.clipboard.writeText(issued)}>copy</Button>
                  <Button variant="outline" onClick={() => setIssued("")}>
                    done
                  </Button>
                </div>
              </div>
            )}
            {scim.tokens.length > 0 && (
              <ul className="divide-y border-y">
                {scim.tokens.map((t) => (
                  <li key={t.id} className="flex items-center gap-4 py-3">
                    <div className="min-w-0 flex-1">
                      <p className="keep-case text-sm">{t.label}</p>
                      <p className="text-[13px] text-muted-foreground">
                        created {day(t.createdAt)} ·{" "}
                        {t.lastUsedAt ? `last used ${day(t.lastUsedAt)}` : "not used yet"}
                      </p>
                    </div>
                    {open === `revoke:${t.id}` ? (
                      <div className="flex gap-2">
                        <Button
                          variant="destructive"
                          onClick={() =>
                            void run(
                              () => api(`/api/school/scim/tokens/${t.id}`, write("DELETE")),
                              `Revoked ${t.label}. Entra can't provision with it any more.`,
                            )
                          }
                        >
                          revoke
                        </Button>
                        <Button variant="outline" onClick={() => setOpen(null)}>
                          cancel
                        </Button>
                      </div>
                    ) : (
                      <Button
                        variant="outline"
                        disabled={open !== null}
                        onClick={() => setOpen(`revoke:${t.id}`)}
                      >
                        revoke
                      </Button>
                    )}
                  </li>
                ))}
              </ul>
            )}
            {open === "token" ? (
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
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
                <label className={`${field} sm:flex-1`}>
                  token name, such as where it&apos;s used
                  <Input
                    maxLength={60}
                    value={label}
                    onChange={(e) => setLabel(e.target.value)}
                    className="keep-case"
                  />
                </label>
                <Button type="submit">create</Button>
                <Button type="button" variant="outline" onClick={() => setOpen(null)}>
                  cancel
                </Button>
              </form>
            ) : scim.tokens.length < 2 ? (
              <Button variant="outline" disabled={open !== null} onClick={() => setOpen("token")}>
                {scim.tokens.length ? "create a second token to rotate" : "create token"}
              </Button>
            ) : (
              <p className="text-[13px] text-muted-foreground">
                Two tokens are active. Revoke the old one once Entra uses the new one.
              </p>
            )}

            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-[13px] text-muted-foreground">
                  <th className="py-2 font-medium">yt4l keeps</th>
                  <th className="py-2 font-medium">
                    from <span className="keep-case">Entra</span>
                  </th>
                  <th className="py-2 text-right font-medium">kept</th>
                </tr>
              </thead>
              <tbody className="divide-y border-y">
                {(
                  [
                    ["externalId", "objectId"],
                    ["userName", "userPrincipalName"],
                    ["active", "Switch([IsSoftDeleted], …)"],
                    ["displayName", "displayName", "keepName"],
                    ['emails[type eq "work"].value', "mail", "keepEmail"],
                  ] as const
                ).map(([attribute, source, setting]) => (
                  <tr key={attribute}>
                    <td className="py-2 font-mono text-xs break-all">{attribute}</td>
                    <td className="py-2 font-mono text-xs break-all">{source}</td>
                    <td className="py-2 text-right text-[13px] text-muted-foreground">
                      {setting ? (
                        <label className="inline-flex min-h-11 items-center gap-2">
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
                          {scim[setting] ? "kept" : "dropped"}
                        </label>
                      ) : (
                        "required"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            {scim.ignored.length > 0 && (
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
                <p className="flex-1 text-[13px] text-muted-foreground">
                  <span className="keep-case">Entra</span> also sends{" "}
                  <span className="keep-case font-mono text-xs">{scim.ignored.join(", ")}</span>.
                  yt4l drops them; delete those mappings in <span className="keep-case">Entra</span>
                  .
                </p>
                <Button
                  variant="outline"
                  disabled={open !== null}
                  onClick={() =>
                    void run(
                      () => api("/api/school/scim", write("PUT", { clearIgnored: true })),
                      "Cleared. Attributes Entra still sends will show again.",
                    )
                  }
                >
                  clear list
                </Button>
              </div>
            )}
          </div>
        </fieldset>
      </details>
    </section>
  )
}
