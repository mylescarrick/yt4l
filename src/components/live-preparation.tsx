import { useAgent } from "agents/react"
import type { SourceState } from "@/video-source"

// Only status travels over this read-only connection. Commands remain authenticated HTTP.
export function LivePreparation({
  id,
  onStatus,
  onError,
  onReconcile,
}: {
  id: string
  onStatus: (status: string, reason?: string) => void
  onError: (message: string) => void
  onReconcile: () => void
}) {
  useAgent<SourceState>({
    agent: "VideoSource",
    basePath: `api/jobs/${id}/live`,
    onStateUpdate(state) {
      if (state.job?.id === id) onStatus(state.status, state.reason)
      else onReconcile()
    },
    onOpen() {
      onError("")
    },
    onClose() {
      onError("Live updates disconnected. Reconnecting… You can also check again.")
    },
    onError() {
      onError("Couldn’t connect to live updates. Check your connection or sign in again.")
    },
  })
  return null
}
