import { useEffect, useState } from "react"
import {
  ArrowDown,
  ArrowUp,
  ListVideo,
  Play,
  Plus,
  RefreshCw,
  Trash2,
  Users,
  X,
} from "lucide-react"
import { Button } from "./ui/button"
import { Card } from "./ui/card"
import { Input } from "./ui/input"
import { Label } from "./ui/label"
import { NativeSelect } from "./ui/native-select"
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs"
import { Textarea } from "./ui/textarea"
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "./ui/alert-dialog"
import { CardHead, IconTile, Notice, StatusPill, sectionLabel } from "./dashboard"
import { cn } from "@/lib/utils"
import { api } from "@/lib/api"
import type { Playlist, Team } from "@/collections"
import type { LibraryVideo } from "@/library"

// Tabs need a non-empty value; the private list has no team ID.
const PRIVATE = "private"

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
    <section aria-labelledby="playlists-heading" className="flex flex-col gap-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 id="playlists-heading" className="text-xl font-medium">
            Playlists
          </h1>
          <p className="text-sm text-muted-foreground">
            Organise saved videos into lessons, privately or with a team.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <Button
            variant="outline"
            size="icon"
            aria-label="Refresh playlists"
            disabled={busy || dirty || loading}
            onClick={() =>
              void run(async () => {
                await refresh()
                if (teamId) setMembers(await api(`/api/teams/${teamId}/members`))
                if (detail) await open(detail.id)
              })
            }
          >
            <RefreshCw className={cn(busy && "animate-spin")} />
          </Button>
          {!newTeam && (
            <Button
              variant="outline"
              disabled={busy || dirty || loading}
              onClick={() => setNewTeam(true)}
            >
              <Users data-icon="inline-start" />
              New team
            </Button>
          )}
        </div>
      </div>
      {error && <Notice ok={false}>{error}</Notice>}
      {notice && <Notice>{notice}</Notice>}
      {loading ? (
        <p className="text-sm text-muted-foreground" role="status">
          Loading playlists…
        </p>
      ) : (
        <fieldset disabled={busy} className="flex min-w-0 flex-col gap-6">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <Tabs
              value={teamId || PRIVATE}
              onValueChange={(value) => choose(value === PRIVATE ? "" : String(value))}
              className="max-w-full overflow-x-auto"
            >
              <TabsList aria-label="Whose playlists">
                {[{ id: PRIVATE, name: "Private" }, ...teams].map((team) => (
                  <TabsTrigger key={team.id} value={team.id} disabled={dirty} className="px-3">
                    {team.name}
                  </TabsTrigger>
                ))}
              </TabsList>
            </Tabs>
            {selectedTeam && (
              <span className="text-sm text-muted-foreground">
                {selectedTeam.role === "owner"
                  ? "You own this team"
                  : selectedTeam.role === "editor"
                    ? "You can edit these playlists"
                    : "You can view these playlists"}
              </span>
            )}
          </div>

          {newTeam && (
            <Card className="gap-0 py-0">
              <CardHead title="New team" description="Share playlists with colleagues." />
              <form
                className="flex flex-col gap-3 border-t px-5 py-4 sm:flex-row sm:items-end"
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
                <div className="flex flex-col gap-2 sm:w-72">
                  <Label htmlFor="team-name">Team name</Label>
                  <Input
                    id="team-name"
                    required
                    maxLength={120}
                    value={teamName}
                    onChange={(e) => setTeamName(e.target.value)}
                  />
                </div>
                <div className="flex gap-2">
                  <Button type="submit" variant="outline" disabled={!teamName.trim()}>
                    Create team
                  </Button>
                  <Button type="button" variant="ghost" onClick={() => setNewTeam(false)}>
                    Cancel
                  </Button>
                </div>
              </form>
            </Card>
          )}

          {selectedTeam && (
            <Card className="gap-0 py-0">
              <CardHead
                title="Members"
                description={`${members.length} ${members.length === 1 ? "member" : "members"} of ${selectedTeam.name}`}
              >
                <Button variant="outline" size="sm" onClick={() => setShowMembers(!showMembers)}>
                  {showMembers ? "Hide members" : "Show members"}
                </Button>
              </CardHead>
              {showMembers && (
                <>
                  <div className={cn(sectionLabel, "flex justify-between")}>
                    <span>Email</span>
                    <span>Role</span>
                  </div>
                  <ul className="divide-y border-t">
                    {members.map((member) => (
                      <li
                        key={member.id}
                        className="flex flex-wrap items-center justify-between gap-2 px-5 py-3 text-sm"
                      >
                        <span className="break-all">{member.email}</span>
                        <span className="flex items-center gap-2">
                          {member.source === "group" && (
                            <StatusPill tone="info">From a linked group</StatusPill>
                          )}
                          <span className="font-mono text-xs text-muted-foreground">
                            {member.role}
                          </span>
                        </span>
                      </li>
                    ))}
                  </ul>
                  {selectedTeam.role === "owner" && (
                    <form
                      className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-4 sm:flex-row sm:items-end"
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
                      <div className="flex flex-col gap-2 sm:flex-1">
                        <Label htmlFor="member-email">Staff email, once they have signed in</Label>
                        <Input
                          id="member-email"
                          type="email"
                          required
                          value={email}
                          onChange={(e) => setEmail(e.target.value)}
                          className="bg-background"
                        />
                      </div>
                      <div className="flex flex-col gap-2">
                        <Label htmlFor="member-role">Role</Label>
                        <NativeSelect
                          id="member-role"
                          value={role}
                          onChange={(e) => setRole(e.target.value)}
                          className="w-full bg-background sm:w-44"
                        >
                          <option value="viewer">Viewer</option>
                          <option value="editor">Editor</option>
                          <option value="owner">Owner</option>
                          <option value="remove">Remove from team</option>
                        </NativeSelect>
                      </div>
                      <Button type="submit" variant="outline" disabled={dirty}>
                        Save member
                      </Button>
                    </form>
                  )}
                </>
              )}
            </Card>
          )}

          {dirty && (
            <p className="text-xs text-muted-foreground">
              You have unsaved changes. Save or discard before switching playlists.
            </p>
          )}

          <div className="grid items-start gap-6 md:grid-cols-[260px_1fr]">
            <Card className="gap-0 py-0">
              <CardHead
                title={selectedTeam ? selectedTeam.name : "Private playlists"}
                description={`${visible.length} ${visible.length === 1 ? "playlist" : "playlists"}`}
              />
              <nav aria-label="Playlists" className="flex flex-col gap-0.5 border-t p-2">
                {visible.map((list) => (
                  <button
                    key={list.id}
                    type="button"
                    disabled={dirty}
                    onClick={() => void run(() => open(list.id))}
                    aria-current={detail?.id === list.id ? "true" : undefined}
                    className={cn(
                      "flex min-h-8 w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm break-words text-foreground/80 hover:bg-muted disabled:opacity-50",
                      detail?.id === list.id && "bg-muted font-medium text-foreground",
                    )}
                  >
                    <ListVideo className="size-4 shrink-0 text-muted-foreground" />
                    <span className="min-w-0">{list.name}</span>
                  </button>
                ))}
                {!visible.length && (
                  <p className="px-2 py-1.5 text-sm text-muted-foreground">
                    No playlists here yet.
                  </p>
                )}
              </nav>
              {writable && (
                <form
                  className="flex gap-2 border-t bg-muted/40 p-3"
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
                    className="bg-background"
                  />
                  <Button
                    variant="outline"
                    size="icon"
                    type="submit"
                    aria-label="Create playlist"
                    disabled={dirty || !name.trim()}
                  >
                    <Plus />
                  </Button>
                </form>
              )}
            </Card>

            {detail ? (
              <Card className="min-w-0 gap-0 py-0">
                <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4">
                  <div className="flex min-w-0 items-center gap-3">
                    <IconTile icon={ListVideo} />
                    <div className="min-w-0">
                      <h2 className="truncate text-sm font-medium">
                        {detail.name || "Untitled playlist"}
                      </h2>
                      <p className="text-sm text-muted-foreground">
                        {detail.items.length} {detail.items.length === 1 ? "video" : "videos"}
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <StatusPill tone={detail.teamId ? "info" : "neutral"}>
                      {detail.teamId ? "Shared with this team" : "Private · only you"}
                    </StatusPill>
                    {!detail.canEdit && <StatusPill tone="neutral">Read-only</StatusPill>}
                    {detail.canEdit && (
                      <Button
                        variant="ghost"
                        size="icon-sm"
                        aria-label="Delete playlist"
                        disabled={dirty}
                        onClick={() => setConfirmDelete(true)}
                      >
                        <Trash2 />
                      </Button>
                    )}
                  </div>
                </div>
                <div className="grid gap-4 border-t px-5 py-4">
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="playlist-name">Playlist name</Label>
                    <Input
                      id="playlist-name"
                      value={detail.name}
                      readOnly={!detail.canEdit}
                      maxLength={120}
                      onChange={(e) => edit({ ...detail, name: e.target.value })}
                    />
                  </div>
                  <div className="flex flex-col gap-2">
                    <Label htmlFor="playlist-notes">Lesson notes</Label>
                    <Textarea
                      id="playlist-notes"
                      rows={2}
                      maxLength={2000}
                      value={detail.description}
                      readOnly={!detail.canEdit}
                      placeholder="What should your class look for?"
                      onChange={(e) => edit({ ...detail, description: e.target.value })}
                    />
                  </div>
                </div>
                <div className={sectionLabel}>Videos</div>
                <ol className="divide-y border-t">
                  {detail.items.map((item, index) => (
                    <li key={item.id} className="flex flex-wrap items-center gap-3 px-5 py-2.5">
                      <span className="w-5 font-mono text-xs text-muted-foreground tabular-nums">
                        {index + 1}
                      </span>
                      <span
                        className={cn(
                          "min-w-0 flex-1 text-sm break-words",
                          !item.video && "text-muted-foreground",
                        )}
                      >
                        {item.video?.title ?? "Video unavailable — copy was removed"}
                      </span>
                      <div className="flex items-center gap-1">
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={!item.video}
                          onClick={() => onPlay(item.id)}
                        >
                          <Play data-icon="inline-start" />
                          Play
                        </Button>
                        {detail.canEdit && (
                          <>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Move item ${index + 1} up`}
                              disabled={index === 0}
                              onClick={() => {
                                const items = [...detail.items]
                                ;[items[index - 1], items[index]] = [items[index], items[index - 1]]
                                edit({ ...detail, items })
                              }}
                            >
                              <ArrowUp />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Move item ${index + 1} down`}
                              disabled={index === detail.items.length - 1}
                              onClick={() => {
                                const items = [...detail.items]
                                ;[items[index + 1], items[index]] = [items[index], items[index + 1]]
                                edit({ ...detail, items })
                              }}
                            >
                              <ArrowDown />
                            </Button>
                            <Button
                              variant="ghost"
                              size="icon-sm"
                              aria-label={`Remove item ${index + 1}`}
                              onClick={() =>
                                edit({
                                  ...detail,
                                  items: detail.items.filter((v) => v.id !== item.id),
                                })
                              }
                            >
                              <X />
                            </Button>
                          </>
                        )}
                      </div>
                    </li>
                  ))}
                  {!detail.items.length && (
                    <li className="px-5 py-3 text-sm text-muted-foreground">
                      Add saved videos to build your lesson.
                    </li>
                  )}
                </ol>
                {detail.canEdit && (
                  <div className="flex flex-col gap-3 border-t bg-muted/40 px-5 py-3 sm:flex-row sm:items-center">
                    <NativeSelect
                      aria-label="Add saved video"
                      className="w-full bg-background sm:flex-1"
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
                    <div className="flex gap-2">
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
                    </div>
                  </div>
                )}
                <AlertDialog open={confirmDelete} onOpenChange={setConfirmDelete}>
                  <AlertDialogContent>
                    <AlertDialogHeader>
                      <AlertDialogTitle>Delete this playlist?</AlertDialogTitle>
                      <AlertDialogDescription>
                        Saved videos will remain in the school library.
                      </AlertDialogDescription>
                    </AlertDialogHeader>
                    <AlertDialogFooter>
                      <AlertDialogCancel>Cancel</AlertDialogCancel>
                      <Button
                        variant="destructive"
                        disabled={busy}
                        onClick={() =>
                          void run(async () => {
                            await api(`/api/playlists/${detail.id}`, { method: "DELETE" })
                            setDetail(null)
                            setDirty(false)
                            setConfirmDelete(false)
                            await refresh()
                            setNotice("Playlist deleted. School videos were kept.")
                          })
                        }
                      >
                        Confirm playlist deletion
                      </Button>
                    </AlertDialogFooter>
                  </AlertDialogContent>
                </AlertDialog>
              </Card>
            ) : (
              <Card className="px-5 py-4 text-sm text-muted-foreground">
                Choose a playlist, or create one for your next lesson.
              </Card>
            )}
          </div>
        </fieldset>
      )}
    </section>
  )
}
