import { useEffect, useState } from "react"
import { ArrowDown, ArrowUp } from "lucide-react"
import { Button } from "./ui/button"
import { Input } from "./ui/input"
import { NativeSelect } from "./ui/native-select"
import { api } from "@/lib/api"
import type { Playlist, Team } from "@/collections"
import type { LibraryVideo } from "@/library"

interface Detail extends Playlist {
  items: { id: string; video: LibraryVideo | null }[]
}

export function Collections({
  videos,
  onPlay,
}: {
  videos: LibraryVideo[]
  onPlay: (id: string) => void
}) {
  const [playlists, setPlaylists] = useState<Playlist[]>([])
  const [teams, setTeams] = useState<Team[]>([])
  const [detail, setDetail] = useState<Detail | null>(null)
  const [members, setMembers] = useState<
    { id: string; email: string; role: string; source: "manual" | "group" }[]
  >([])
  const [showMembers, setShowMembers] = useState(false)
  const [newTeam, setNewTeam] = useState(false)
  const [teamId, setTeamId] = useState("")
  const [name, setName] = useState("")
  const [teamName, setTeamName] = useState("")
  const [email, setEmail] = useState("")
  const [role, setRole] = useState("viewer")
  const [error, setError] = useState("")
  const [notice, setNotice] = useState("")
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [dirty, setDirty] = useState(false)
  const [confirmDelete, setConfirmDelete] = useState(false)

  async function refresh() {
    const [lists, groups] = await Promise.all([
      api<Playlist[]>("/api/playlists"),
      api<Team[]>("/api/teams"),
    ])
    setPlaylists(lists)
    setTeams(groups)
  }
  useEffect(() => {
    void refresh()
      .catch((e: Error) => setError(e.message))
      .finally(() => setLoading(false))
  }, [])
  async function run(action: () => Promise<void>) {
    setBusy(true)
    setError("")
    setNotice("")
    try {
      await action()
    } catch (e) {
      setError((e as Error).message)
    } finally {
      setBusy(false)
    }
  }
  async function open(id: string) {
    const result = await api<Detail>(`/api/playlists/${id}`)
    setDetail(result)
    setDirty(false)
    setConfirmDelete(false)
  }
  function edit(next: Detail) {
    setDetail(next)
    setDirty(true)
    setConfirmDelete(false)
  }
  function choose(id: string) {
    setTeamId(id)
    setDetail(null)
    setMembers([])
    setShowMembers(false)
    if (id)
      void run(async () => {
        setMembers(await api(`/api/teams/${id}/members`))
      })
  }
  const selectedTeam = teams.find((team) => team.id === teamId)
  const writable = !selectedTeam || selectedTeam.role !== "viewer"
  const visible = playlists.filter((list) => (teamId ? list.teamId === teamId : !list.teamId))
  const write = (method: string, data: unknown) => ({
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  })

  return (
    <section aria-labelledby="playlists-heading" className="collections-panel rounded-lg border">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h2 id="playlists-heading" className="text-base font-medium">
          lesson playlists
        </h2>
        <Button
          variant="outline"
          disabled={busy || dirty || loading}
          onClick={() =>
            void run(async () => {
              await refresh()
              if (teamId) setMembers(await api(`/api/teams/${teamId}/members`))
              if (detail) await open(detail.id)
            })
          }
        >
          refresh
        </Button>
      </div>
      <p className="mt-2 text-sm text-muted-foreground">
        Organise saved videos into lessons, privately or with a team.
      </p>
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
      {loading ? (
        <p className="mt-5 text-sm" role="status">
          Loading playlists…
        </p>
      ) : (
        <>
          <fieldset disabled={busy} className="mt-6 space-y-5 min-w-0">
            <div
              role="group"
              aria-label="Whose playlists"
              className="flex flex-wrap items-end gap-x-1 border-b"
            >
              {[{ id: "", name: "private" }, ...teams].map((team) => (
                <button
                  key={team.id}
                  aria-pressed={teamId === team.id}
                  disabled={dirty}
                  onClick={() => choose(team.id)}
                  className={`-mb-px min-h-11 border-b-2 px-3 text-sm disabled:opacity-50 ${team.id ? "keep-case" : ""} ${teamId === team.id ? "border-foreground font-medium" : "border-transparent text-muted-foreground hover:text-foreground"}`}
                >
                  {team.name}
                </button>
              ))}
              {!newTeam && (
                <Button
                  variant="outline"
                  className="mb-1 ml-auto"
                  disabled={dirty}
                  onClick={() => setNewTeam(true)}
                >
                  new team
                </Button>
              )}
            </div>
            {newTeam && (
              <form
                className="flex flex-col gap-2 sm:flex-row sm:items-end"
                onSubmit={(e) => {
                  e.preventDefault()
                  void run(async () => {
                    const created = await api<{ id: string }>(
                      "/api/teams",
                      write("POST", { name: teamName }),
                    )
                    setTeamName("")
                    setNewTeam(false)
                    await refresh()
                    choose(created.id)
                  })
                }}
              >
                <label className="flex flex-col gap-1 text-[13px] text-muted-foreground sm:w-64">
                  team name
                  <Input
                    required
                    maxLength={120}
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                    className="keep-case"
                  />
                </label>
                <Button type="submit" disabled={!teamName.trim()}>
                  create
                </Button>
                <Button type="button" variant="outline" onClick={() => setNewTeam(false)}>
                  cancel
                </Button>
              </form>
            )}
            {selectedTeam && (
              <div className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <p className="text-[13px] text-muted-foreground">
                    {selectedTeam.role === "owner"
                      ? "you own this team"
                      : selectedTeam.role === "editor"
                        ? "you can edit these playlists"
                        : "you can view these playlists"}{" "}
                    · {members.length} {members.length === 1 ? "member" : "members"}
                  </p>
                  <Button variant="outline" onClick={() => setShowMembers(!showMembers)}>
                    {showMembers ? "hide members" : "members"}
                  </Button>
                </div>
                {showMembers && (
                  <div className="space-y-3">
                    <ul className="divide-y border-y">
                      {members.map((member) => (
                        <li
                          key={member.id}
                          className="flex flex-wrap items-baseline justify-between gap-2 py-2 text-sm"
                        >
                          <span className="keep-case break-all">{member.email}</span>
                          <span className="text-[13px] text-muted-foreground">
                            {member.role}
                            {member.source === "group" ? " · from a linked group" : ""}
                          </span>
                        </li>
                      ))}
                    </ul>
                    {selectedTeam.role === "owner" && (
                      <form
                        className="flex flex-col gap-2 sm:flex-row sm:items-end"
                        onSubmit={(e) => {
                          e.preventDefault()
                          void run(async () => {
                            await api(`/api/teams/${teamId}/members`, write("PUT", { email, role }))
                            setEmail("")
                            await refresh()
                            setDetail(null)
                            setDirty(false)
                            try {
                              setMembers(await api(`/api/teams/${teamId}/members`))
                            } catch {
                              choose("")
                            }
                            setNotice("Team membership updated.")
                          })
                        }}
                      >
                        <label className="flex flex-col gap-1 text-[13px] text-muted-foreground sm:flex-1">
                          staff email, once they have signed in
                          <Input
                            type="email"
                            required
                            value={email}
                            onChange={(e) => setEmail(e.target.value)}
                            className="keep-case"
                          />
                        </label>
                        <label className="flex flex-col gap-1 text-[13px] text-muted-foreground">
                          role
                          <NativeSelect value={role} onChange={(e) => setRole(e.target.value)}>
                            <option value="viewer">viewer</option>
                            <option value="editor">editor</option>
                            <option value="owner">owner</option>
                            <option value="remove">remove from team</option>
                          </NativeSelect>
                        </label>
                        <Button type="submit" variant="outline" disabled={dirty}>
                          save member
                        </Button>
                      </form>
                    )}
                  </div>
                )}
              </div>
            )}
            {dirty && (
              <p className="text-xs text-muted-foreground">
                You have unsaved changes. Save or discard before switching playlists.
              </p>
            )}
            <div className="grid gap-6 md:grid-cols-[220px_1fr]">
              <div className="space-y-3">
                <nav aria-label="Playlists" className="space-y-1">
                  {visible.map((list) => (
                    <button
                      key={list.id}
                      disabled={dirty}
                      onClick={() => void run(() => open(list.id))}
                      aria-current={detail?.id === list.id ? "true" : undefined}
                      className={`keep-case w-full min-h-11 rounded-lg px-3 py-2 text-left text-sm break-words hover:bg-background disabled:opacity-50 ${detail?.id === list.id ? "bg-background font-medium" : ""}`}
                    >
                      {list.name}
                    </button>
                  ))}
                  {!visible.length && (
                    <p className="py-3 text-sm text-muted-foreground">No playlists here yet.</p>
                  )}
                </nav>
                {writable && (
                  <form
                    className="space-y-2"
                    onSubmit={(e) => {
                      e.preventDefault()
                      void run(async () => {
                        const created = await api<{ id: string }>(
                          "/api/playlists",
                          write("POST", { name, ...(teamId ? { teamId } : {}) }),
                        )
                        setName("")
                        await refresh()
                        await open(created.id)
                      })
                    }}
                  >
                    <Input
                      aria-label="New playlist name"
                      placeholder="New playlist name"
                      maxLength={120}
                      required
                      value={name}
                      disabled={dirty}
                      onChange={(e) => setName(e.target.value)}
                    />
                    <Button variant="outline" type="submit" disabled={dirty || !name.trim()}>
                      create playlist
                    </Button>
                  </form>
                )}
              </div>
              {detail ? (
                <div className="min-w-0 space-y-4 border-t pt-5 md:border-t-0 md:border-l md:pt-0 md:pl-6">
                  <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                    <span>{detail.teamId ? "Shared with this team" : "Private · only you"}</span>
                    {!detail.canEdit && <span>· Read-only</span>}
                  </div>
                  <label className="block text-sm">
                    Playlist name
                    <Input
                      className="mt-1"
                      value={detail.name}
                      readOnly={!detail.canEdit}
                      maxLength={120}
                      onChange={(e) => edit({ ...detail, name: e.target.value })}
                    />
                  </label>
                  <label className="block text-sm">
                    Lesson notes
                    <textarea
                      className="mt-1 w-full rounded-lg border bg-background p-3 text-sm"
                      rows={2}
                      maxLength={2000}
                      value={detail.description}
                      readOnly={!detail.canEdit}
                      placeholder="What should your class look for?"
                      onChange={(e) => edit({ ...detail, description: e.target.value })}
                    />
                  </label>
                  <ol className="space-y-2">
                    {detail.items.map((item, index) => (
                      <li
                        key={item.id}
                        className="flex flex-wrap items-center gap-2 rounded-lg border p-3"
                      >
                        <span className="text-xs text-muted-foreground">{index + 1}.</span>
                        <span className="min-w-0 flex-1 text-sm break-words">
                          {item.video?.title ?? "Video unavailable — copy was removed"}
                        </span>
                        <div className="flex items-center gap-1">
                          <Button
                            variant="outline"
                            disabled={!item.video}
                            onClick={() => onPlay(item.id)}
                          >
                            Play
                          </Button>
                          {detail.canEdit && (
                            <>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Move item ${index + 1} up`}
                                disabled={index === 0}
                                onClick={() => {
                                  const items = [...detail.items]
                                  ;[items[index - 1], items[index]] = [
                                    items[index],
                                    items[index - 1],
                                  ]
                                  edit({ ...detail, items })
                                }}
                              >
                                <ArrowUp />
                              </Button>
                              <Button
                                variant="ghost"
                                size="icon"
                                aria-label={`Move item ${index + 1} down`}
                                disabled={index === detail.items.length - 1}
                                onClick={() => {
                                  const items = [...detail.items]
                                  ;[items[index + 1], items[index]] = [
                                    items[index],
                                    items[index + 1],
                                  ]
                                  edit({ ...detail, items })
                                }}
                              >
                                <ArrowDown />
                              </Button>
                              <Button
                                variant="ghost"
                                aria-label={`Remove item ${index + 1}`}
                                onClick={() =>
                                  edit({
                                    ...detail,
                                    items: detail.items.filter((v) => v.id !== item.id),
                                  })
                                }
                              >
                                Remove
                              </Button>
                            </>
                          )}
                        </div>
                      </li>
                    ))}
                  </ol>
                  {!detail.items.length && (
                    <p className="text-sm text-muted-foreground">
                      Add saved videos to build your lesson.
                    </p>
                  )}
                  {detail.canEdit && (
                    <>
                      <NativeSelect
                        aria-label="Add saved video"
                        className="w-full"
                        value=""
                        disabled={detail.items.length >= 100}
                        onChange={(e) => {
                          const video = videos.find((v) => v.id === e.target.value)
                          if (video)
                            edit({ ...detail, items: [...detail.items, { id: video.id, video }] })
                        }}
                      >
                        <option value="">Add a video from the loaded library…</option>
                        {videos
                          .filter((v) => !detail.items.some((item) => item.id === v.id))
                          .map((v) => (
                            <option key={v.id} value={v.id}>
                              {v.title}
                            </option>
                          ))}
                      </NativeSelect>
                      <div className="flex flex-wrap gap-2">
                        <Button
                          disabled={!dirty || !detail.name.trim()}
                          onClick={() =>
                            void run(async () => {
                              await api(
                                `/api/playlists/${detail.id}`,
                                write("PUT", {
                                  name: detail.name,
                                  description: detail.description,
                                  revision: detail.revision,
                                  videoIds: detail.items.map((item) => item.id),
                                }),
                              )
                              await open(detail.id)
                              await refresh()
                              setNotice("Playlist saved. No video copies were created or deleted.")
                            })
                          }
                        >
                          Save changes
                        </Button>
                        {dirty && (
                          <Button
                            variant="outline"
                            onClick={() => {
                              setDetail(null)
                              setDirty(false)
                              setError("")
                            }}
                          >
                            Discard changes
                          </Button>
                        )}
                        <Button
                          variant="ghost"
                          disabled={dirty}
                          onClick={() => setConfirmDelete(!confirmDelete)}
                        >
                          Delete playlist
                        </Button>
                      </div>
                      {confirmDelete && (
                        <div className="rounded-lg border p-3 text-sm">
                          <p>
                            Delete this playlist? Saved videos will remain in the school library.
                          </p>
                          <div className="mt-3 flex gap-2">
                            <Button
                              variant="destructive"
                              onClick={() =>
                                void run(async () => {
                                  await api(`/api/playlists/${detail.id}`, { method: "DELETE" })
                                  setDetail(null)
                                  setDirty(false)
                                  await refresh()
                                  setNotice("Playlist deleted. School videos were kept.")
                                })
                              }
                            >
                              Confirm playlist deletion
                            </Button>
                            <Button variant="outline" onClick={() => setConfirmDelete(false)}>
                              Cancel
                            </Button>
                          </div>
                        </div>
                      )}
                    </>
                  )}
                </div>
              ) : (
                <div className="rounded-xl border border-dashed p-8 text-sm text-muted-foreground">
                  Choose a playlist, or create one for your next lesson.
                </div>
              )}
            </div>
          </fieldset>
        </>
      )}
    </section>
  )
}
